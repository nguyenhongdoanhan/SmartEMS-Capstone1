# OSRM - real road routing (one-time data preparation)

Without OSRM every ETA is a straight-line estimate (`source: "fallback"`). With it the
matching engine ranks ambulances by real driving time and the dispatcher map draws the
real road route (`source: "osrm"`).

`docker/osrm/data/` is git-ignored: each machine prepares its own copy (about 2 minutes).

## 1. Get road data for the demo area (Da Nang + surroundings)

The demo data (stations, hospitals, ambulances) all sits around Da Nang, so a city extract
is enough and processes in seconds. Overpass is used because it serves a bounding box
directly; the Geofabrik country extract is a few hundred MB and its "latest" link was
returning 404 when this was set up.

```powershell
cd docker/osrm/data      # create the folder if it does not exist
$q = '[out:xml][timeout:300];(way["highway"](15.85,107.85,16.30,108.50);>;);out meta;'
curl.exe -sS --max-time 300 --fail -o region.osm --data-urlencode "data=$q" https://overpass.kumi.systems/api/interpreter
```

If that mirror is busy try `https://overpass.private.coffee/api/interpreter`.
(`overpass-api.de` failed the TLS handshake from Windows `curl` here.)

Another area: change the four numbers `south,west,north,east`. Keep the box under a few
hundred square km, the public Overpass servers reject very large queries.

## 2. Build the routing graph

```powershell
cd docker/osrm/data
$v = "$((Get-Location).Path):/data"
docker run --rm -v $v osrm/osrm-backend osrm-extract   -p /opt/car.lua /data/region.osm
docker run --rm -v $v osrm/osrm-backend osrm-partition /data/region.osrm
docker run --rm -v $v osrm/osrm-backend osrm-customize /data/region.osrm
```

## 3. Start it and check

```powershell
docker compose up -d osrm   # also started by a plain `docker compose up -d`
curl.exe "http://localhost:5000/route/v1/driving/108.2022,16.0544;108.2300,16.0700?overview=false"
```

Expect `"code":"Ok"` and a distance around 5 km (the straight line between those two
points is 2 km - the difference is exactly what OSRM adds over the fallback).

If host port 5000 is taken, set `OSRM_PORT=5001` in the repo-root `.env`; the backend
reaches it by service name (`OSRM_URL=http://osrm:5000`), so nothing else changes.

## Notes
- A whole-country extract also works (needs a few GB of RAM to process): put a `.osm.pbf`
  in `data/` named `region.osm.pbf` and run the same three commands with that file name.
- If OSRM is stopped the backend silently degrades to straight-line ETAs
  (`routing_service.py`, 3 s timeout) and everything keeps working.
