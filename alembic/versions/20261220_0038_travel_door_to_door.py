"""Holiday travel: pickup outside Ado-Ekiti and home drop-off, priced by distance.

Revision ID: 20261220_0038
Revises: 20261220_0037
"""

import sqlalchemy as sa
from alembic import op

revision = "20261220_0038"
down_revision = "20261220_0037"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("travel_departures", sa.Column("home_pickup_per_km", sa.Numeric(12, 2), nullable=True))
    op.add_column("travel_departures", sa.Column("home_pickup_max_km", sa.Integer(), nullable=False,
                                                 server_default="40"))
    op.add_column("travel_departures", sa.Column("drop_off_latitude", sa.Float(), nullable=True))
    op.add_column("travel_departures", sa.Column("drop_off_longitude", sa.Float(), nullable=True))
    op.add_column("travel_departures", sa.Column("home_dropoff_fee", sa.Numeric(12, 2), nullable=True))
    op.add_column("travel_departures", sa.Column("home_dropoff_per_km", sa.Numeric(12, 2), nullable=True))
    op.add_column("travel_departures", sa.Column("home_dropoff_max_km", sa.Integer(), nullable=False,
                                                 server_default="30"))
    op.add_column("travel_bookings", sa.Column("dropoff_mode", sa.String(8), nullable=False, server_default="spot"))
    op.add_column("travel_bookings", sa.Column("dropoff_address", sa.String(200), nullable=True))
    op.add_column("travel_bookings", sa.Column("dropoff_latitude", sa.Float(), nullable=True))
    op.add_column("travel_bookings", sa.Column("dropoff_longitude", sa.Float(), nullable=True))
    op.add_column("travel_bookings", sa.Column("dropoff_fee", sa.Numeric(12, 2), nullable=False,
                                               server_default="0"))
    op.create_check_constraint("ck_travel_bookings_dropoff_mode", "travel_bookings",
                               "dropoff_mode IN ('spot', 'home')")
    op.create_check_constraint("ck_travel_bookings_dropoff_fee", "travel_bookings", "dropoff_fee >= 0")


def downgrade() -> None:
    op.drop_constraint("ck_travel_bookings_dropoff_fee", "travel_bookings", type_="check")
    op.drop_constraint("ck_travel_bookings_dropoff_mode", "travel_bookings", type_="check")
    for column in ("dropoff_fee", "dropoff_longitude", "dropoff_latitude", "dropoff_address", "dropoff_mode"):
        op.drop_column("travel_bookings", column)
    for column in ("home_dropoff_max_km", "home_dropoff_per_km", "home_dropoff_fee", "drop_off_longitude",
                   "drop_off_latitude", "home_pickup_max_km", "home_pickup_per_km"):
        op.drop_column("travel_departures", column)
