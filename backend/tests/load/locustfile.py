"""Stress test: several ambulances streaming GPS at 1 Hz while dispatchers poll the board.

    pip install locust
    locust -f tests/load/locustfile.py --host http://localhost:8000
    # headless, 10 users, 30 s:
    locust -f tests/load/locustfile.py --host http://localhost:8001 \
           --headless -u 10 -r 5 -t 30s

Seed the demo data first (creates the accounts this file logs in with):
    docker compose exec backend python -m scripts.seed_demo --reset

What it exercises, in the proportions the real system sees:
  - DriverUser: POST /ambulances/{id}/location once a second (the hot path the
    < 1.5 s latency target is measured on)
  - DispatcherUser: the three read endpoints the console refreshes

Locust reports response times per endpoint; the location endpoint is the one to watch.
A driver whose account has no ambulance assigned stops itself rather than hammering
the API with 403s.
"""
import random
from datetime import datetime, timezone

from locust import HttpUser, between, task

PASSWORD = "Smart@123"
DRIVERS = ["driver1@smartems.local", "driver2@smartems.local", "driver3@smartems.local"]
DISPATCHERS = ["dispatcher@smartems.local", "dispatcher2@smartems.local"]
API = "/api/v1"

# A short drive around Da Nang; each driver walks this path on a loop.
ROUTE = [(16.0471 + i * 0.0006, 108.2208 + i * 0.0004) for i in range(60)]


def login(client, email: str) -> str | None:
    with client.post(f"{API}/auth/login",
                     data={"username": email, "password": PASSWORD},
                     name="/auth/login", catch_response=True) as res:
        if res.status_code != 200:
            res.failure(f"login failed: {res.status_code}")
            return None
        return res.json()["access_token"]


class DriverUser(HttpUser):
    """One ambulance streaming its position once a second."""
    wait_time = between(1.0, 1.0)   # 1 Hz, matching the mobile app's GPS interval

    def on_start(self):
        self.token = login(self.client, random.choice(DRIVERS))
        if not self.token:
            self.stop()
            return
        self.headers = {"Authorization": f"Bearer {self.token}"}
        res = self.client.get(f"{API}/users/me/ambulance", headers=self.headers,
                              name="/users/me/ambulance")
        if res.status_code != 200:
            # 409 = no ambulance assigned. Hammering the API with 403s afterwards
            # would only pollute the report.
            self.stop()
            return
        self.ambulance_id = res.json()["ambulance_id"]
        self.step = random.randrange(len(ROUTE))

    @task
    def post_location(self):
        lat, lng = ROUTE[self.step % len(ROUTE)]
        self.step += 1
        self.client.post(
            f"{API}/ambulances/{self.ambulance_id}/location",
            json={"latitude": lat, "longitude": lng,
                  "speed": random.uniform(20, 60), "heading": random.uniform(0, 359),
                  "client_sent_at": datetime.now(timezone.utc).isoformat()},
            headers=self.headers,
            name="/ambulances/{id}/location",
        )


class DispatcherUser(HttpUser):
    """The console's periodic refresh: the queue, the fleet, the counters."""
    wait_time = between(2, 5)

    def on_start(self):
        self.token = login(self.client, random.choice(DISPATCHERS))
        if not self.token:
            self.stop()
            return
        self.headers = {"Authorization": f"Bearer {self.token}"}

    @task(3)
    def list_emergencies(self):
        self.client.get(f"{API}/emergencies", headers=self.headers, name="/emergencies")

    @task(3)
    def list_ambulances(self):
        self.client.get(f"{API}/ambulances", headers=self.headers, name="/ambulances")

    @task(1)
    def dashboard(self):
        self.client.get(f"{API}/stats/dashboard", headers=self.headers,
                        name="/stats/dashboard")
