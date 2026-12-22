FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1

# This image is the local development and demo image: docker-compose mounts the source
# over /app and runs uvicorn with --reload. So it installs the DEV requirements, which
# include pytest - otherwise `docker compose exec backend pytest` fails on a fresh build
# and the test run-book in tong_hop.md does not work from scratch.
# For a slim production image, install requirements.txt instead and drop --reload.
COPY requirements.txt requirements-dev.txt ./
RUN pip install --no-cache-dir -r requirements-dev.txt

COPY . .
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--reload"]
