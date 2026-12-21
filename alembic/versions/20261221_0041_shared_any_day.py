"""Shared seats on any day: a seat price and usual time on each route.

Revision ID: 20261221_0041
Revises: 20261220_0040
"""

import sqlalchemy as sa
from alembic import op

revision = "20261221_0041"
down_revision = "20261220_0040"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("private_routes", sa.Column("seat_price", sa.Numeric(12, 2), nullable=True))
    op.add_column("private_routes", sa.Column("shared_time", sa.String(5), nullable=False, server_default="07:00"))
    op.add_column("travel_departures", sa.Column("shared_route_id", sa.Integer(), nullable=True))
    op.create_index("ix_travel_departures_shared_route_id", "travel_departures", ["shared_route_id"])
    # Start each route's seat price from the latest scheduled shared trip on it.
    op.execute("""
        UPDATE private_routes SET seat_price = (
            SELECT d.price_per_seat FROM travel_departures d
            WHERE lower(d.origin) = lower(private_routes.origin)
              AND lower(d.destination) = lower(private_routes.destination)
              AND d.sell_seats AND d.private_route_id IS NULL AND d.private_request_id IS NULL
            ORDER BY d.departs_at DESC LIMIT 1)
    """)


def downgrade() -> None:
    op.drop_index("ix_travel_departures_shared_route_id", table_name="travel_departures")
    op.drop_column("travel_departures", "shared_route_id")
    op.drop_column("private_routes", "shared_time")
    op.drop_column("private_routes", "seat_price")
