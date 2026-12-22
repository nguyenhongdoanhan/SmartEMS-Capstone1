"""add ambulances.position_at

`last_seen_at` answers "is the phone still reachable?" (GPS fix OR WebSocket heartbeat).
`position_at` answers "how old is the stored position?" (GPS fix only), so a phone that still
pings while its GPS is dead can be shown to the dispatcher with an honest "position is N minutes old".

Revision ID: c7a1d2e9f3b4
Revises: b4e3f0ef7bbc
Create Date: 2026-12-14 09:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = 'c7a1d2e9f3b4'
down_revision = 'b4e3f0ef7bbc'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('ambulances', sa.Column('position_at', sa.DateTime(timezone=True), nullable=True))
    # Until now only a GPS fix ever wrote last_seen_at, so for existing rows it IS the position age.
    op.execute("UPDATE ambulances SET position_at = last_seen_at WHERE last_seen_at IS NOT NULL")


def downgrade() -> None:
    op.drop_column('ambulances', 'position_at')
