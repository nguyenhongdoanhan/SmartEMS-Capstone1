"""Create a complete, ready-to-demo dataset: stations, hospitals, ambulances, users.

    docker compose exec backend python -m scripts.seed_demo
    docker compose exec backend python -m scripts.seed_demo --reset   # wipe operational data

Idempotent: re-running it does not duplicate anything, so it is safe to call after every
`alembic upgrade head`. Passwords are intentionally simple - this is an academic
prototype seeded with fake data, never real patient or staff records.

Coordinates are real places in Da Nang so the GIS screens and OSRM routing look sensible.
"""
import argparse
import asyncio
import sys

from geoalchemy2 import WKTElement
from sqlalchemy import delete, select

from app.core.security import hash_password
from app.database.database import SessionLocal
from app.models.ambulance import Ambulance
from app.models.dispatch import Dispatch
from app.models.emergency import Emergency
from app.models.event_log import EventLog
from app.models.gps_location import GPSLocation
from app.models.hospital import Hospital
from app.models.station import Station
from app.models.trip import Trip
from app.models.user import DriverProfile, User

DEFAULT_PASSWORD = "Smart@123"

# name, address, (lat, lng)
STATIONS = [
    ("Trạm S1 Sơn Trà", "Phường An Hải Bắc, Sơn Trà, Đà Nẵng", (16.0785, 108.2467)),
    ("Trạm S2 Hải Châu", "Phường Hải Châu 1, Hải Châu, Đà Nẵng", (16.0678, 108.2208)),
    ("Trạm S3 Liên Chiểu", "Phường Hòa Khánh Bắc, Liên Chiểu, Đà Nẵng", (16.0750, 108.1500)),
]

HOSPITALS = [
    ("BV Đà Nẵng", "124 Hải Phòng, Thạch Thang, Hải Châu", "02383821118", (16.0741, 108.2169)),
    ("BV C Đà Nẵng", "122 Hải Phòng, Thạch Thang, Hải Châu", "02383822480", (16.0735, 108.2142)),
    ("BV Hoàn Mỹ Đà Nẵng", "161 Nguyễn Văn Linh, Thanh Khê", "02383650676", (16.0607, 108.2110)),
    ("BV Gia đình Đà Nẵng", "73 Nguyễn Hữu Thọ, Hải Châu", "02363632111", (16.0333, 108.2102)),
]

# plate, station index, (lat, lng) - spread out so matching has something to rank
AMBULANCES = [
    ("43A-00001", 0, (16.0785, 108.2467)),
    ("43A-00002", 1, (16.0678, 108.2208)),
    ("43A-00003", 1, (16.0620, 108.2240)),
    ("43A-00004", 2, (16.0750, 108.1500)),
    ("43A-00005", 0, (16.0840, 108.2390)),
]

# email, full name, phone, role, ambulance index (drivers only)
USERS = [
    ("admin@smartems.local", "Quản trị hệ thống", "0905000001", "admin", None),
    ("dispatcher@smartems.local", "Hoàng Vũ - Điều phối", "0905000002", "dispatcher", None),
    ("dispatcher2@smartems.local", "Lê Minh - Điều phối", "0905000003", "dispatcher", None),
    # One driver per ambulance. An ambulance without a driver is skipped by matching
    # (nobody could accept its dispatch), so leaving any vehicle unmanned would silently
    # shrink the demo fleet - and a caller standing next to that vehicle would wait for
    # an ambulance that never comes.
    ("driver1@smartems.local", "Nguyễn Văn B", "0905000011", "driver", 0),
    ("driver2@smartems.local", "Trần Văn C", "0905000012", "driver", 1),
    ("driver3@smartems.local", "Phạm Văn D", "0905000013", "driver", 2),
    ("driver4@smartems.local", "Lê Văn E", "0905000014", "driver", 3),
    ("driver5@smartems.local", "Võ Văn F", "0905000015", "driver", 4),
    # Callers use the hidden-email convention of the mobile app: {phone}@caller.smartems.app
    ("0905123456@caller.smartems.app", "Nguyễn Thị Mai", "0905123456", "caller", None),
    ("0905123457@caller.smartems.app", "Trần Văn Nam", "0905123457", "caller", None),
]


def point(coords: tuple[float, float]) -> WKTElement:
    lat, lng = coords
    return WKTElement(f"POINT({lng} {lat})", srid=4326)


async def reset_operational(db) -> None:
    """Delete everything that a demo run produces, keeping the reference data."""
    for model in (GPSLocation, Trip, Dispatch, Emergency, EventLog):
        await db.execute(delete(model))
    await db.execute(
        Ambulance.__table__.update().values(status="AVAILABLE")
    )
    await db.commit()
    print("Reset: emergencies, dispatches, trips, GPS history and event logs cleared")


async def seed(reset: bool = False) -> None:
    async with SessionLocal() as db:
        if reset:
            await reset_operational(db)

        station_ids: list[int] = []
        for name, address, coords in STATIONS:
            existing = (await db.execute(
                select(Station).where(Station.name == name)
            )).scalar_one_or_none()
            if existing is None:
                existing = Station(name=name, address=address, location=point(coords))
                db.add(existing)
                await db.flush()
                print(f"  + station {name}")
            station_ids.append(existing.id)

        for name, address, phone, coords in HOSPITALS:
            existing = (await db.execute(
                select(Hospital).where(Hospital.name == name)
            )).scalar_one_or_none()
            if existing is None:
                db.add(Hospital(name=name, address=address, phone=phone,
                                location=point(coords)))
                print(f"  + hospital {name}")

        ambulance_ids: list[int] = []
        for plate, station_idx, coords in AMBULANCES:
            existing = (await db.execute(
                select(Ambulance).where(Ambulance.plate_number == plate)
            )).scalar_one_or_none()
            if existing is None:
                existing = Ambulance(plate_number=plate, status="AVAILABLE",
                                     station_id=station_ids[station_idx],
                                     current_location=point(coords))
                db.add(existing)
                await db.flush()
                print(f"  + ambulance {plate}")
            else:
                # Pin known plates back to their intended place so matching results are
                # reproducible no matter what a previous demo run left behind.
                existing.station_id = station_ids[station_idx]
                existing.current_location = point(coords)
            ambulance_ids.append(existing.id)

        await db.commit()

        for email, full_name, phone, role, amb_idx in USERS:
            user = (await db.execute(
                select(User).where(User.email == email)
            )).scalar_one_or_none()
            if user is None:
                user = User(email=email, hashed_password=hash_password(DEFAULT_PASSWORD),
                            full_name=full_name, phone=phone, role=role)
                db.add(user)
                await db.flush()
                print(f"  + {role:<10} {email}")
            if role == "driver":
                profile = (await db.execute(
                    select(DriverProfile).where(DriverProfile.user_id == user.id)
                )).scalar_one_or_none()
                ambulance_id = ambulance_ids[amb_idx] if amb_idx is not None else None
                if profile is None:
                    db.add(DriverProfile(user_id=user.id, license_no=f"DN-{user.id:05d}",
                                         ambulance_id=ambulance_id))
                    print(f"      assigned to ambulance id {ambulance_id}")
                elif profile.ambulance_id is None:
                    profile.ambulance_id = ambulance_id
        await db.commit()

    print("\nSeed complete. Accounts (password for all: " + DEFAULT_PASSWORD + ")")
    for email, _, _, role, _ in USERS:
        print(f"  {role:<10} {email}")
    print("\nCallers log into the mobile app with the PHONE NUMBER, not the email:")
    print("  0905123456 / " + DEFAULT_PASSWORD)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reset", action="store_true",
                        help="clear emergencies/dispatches/trips/GPS before seeding")
    args = parser.parse_args()
    try:
        asyncio.run(seed(reset=args.reset))
    except Exception as exc:  # noqa: BLE001
        print(f"Seed failed: {exc}", file=sys.stderr)
        raise SystemExit(1)
