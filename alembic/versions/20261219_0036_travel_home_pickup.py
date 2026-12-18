"""Holiday travel: home pickup for private trips.

Revision ID: 20261219_0036
Revises: 20261218_0035
"""

import sqlalchemy as sa
from alembic import op

revision = "20261219_0036"
down_revision = "20261218_0035"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("travel_departures", sa.Column("home_pickup_fee", sa.Numeric(12, 2), nullable=True))
    op.create_check_constraint("ck_travel_departures_home_fee", "travel_departures",
                               "home_pickup_fee IS NULL OR home_pickup_fee >= 0")
    op.add_column("travel_bookings", sa.Column("pickup_mode", sa.String(8), nullable=False, server_default="spot"))
    op.add_column("travel_bookings", sa.Column("pickup_address", sa.String(200), nullable=True))
    op.add_column("travel_bookings", sa.Column("pickup_latitude", sa.Float(), nullable=True))
    op.add_column("travel_bookings", sa.Column("pickup_longitude", sa.Float(), nullable=True))
    op.add_column("travel_bookings", sa.Column("pickup_fee", sa.Numeric(12, 2), nullable=False, server_default="0"))
    op.add_column("travel_bookings", sa.Column("driver_on_way_at", sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint("ck_travel_bookings_pickup_mode", "travel_bookings", "pickup_mode IN ('spot', 'home')")
    op.create_check_constraint("ck_travel_bookings_pickup_fee", "travel_bookings", "pickup_fee >= 0")


def downgrade() -> None:
    op.drop_constraint("ck_travel_bookings_pickup_fee", "travel_bookings", type_="check")
    op.drop_constraint("ck_travel_bookings_pickup_mode", "travel_bookings", type_="check")
    for column in ("driver_on_way_at", "pickup_fee", "pickup_longitude", "pickup_latitude", "pickup_address",
                   "pickup_mode"):
        op.drop_column("travel_bookings", column)
    op.drop_constraint("ck_travel_departures_home_fee", "travel_departures", type_="check")
    op.drop_column("travel_departures", "home_pickup_fee")
