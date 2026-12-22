-- DEPRECATED: use the Python seeder instead, which also creates the user accounts,
-- binds each driver to an ambulance, and is idempotent:
--
--   docker compose exec backend python -m scripts.seed_demo
--   docker compose exec backend python -m scripts.seed_demo --reset   # clear demo data
--
-- This file is kept only because docker-compose mounts ./database into the db container.
-- Running it is harmless but it creates reference data WITHOUT users, so the apps cannot
-- log in and `ensure_driver_assigned` will reject every driver action.
SELECT 'Use: docker compose exec backend python -m scripts.seed_demo' AS notice;
