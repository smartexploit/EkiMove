"""Private car hire: routes and a pool of cars, booked at the passenger's chosen time.

Revision ID: 20261220_0039
Revises: 20261220_0038
"""

import sqlalchemy as sa
from alembic import op

revision = "20261220_0039"
down_revision = "20261220_0038"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "private_routes",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("origin", sa.String(80), nullable=False),
        sa.Column("pickup_spot", sa.String(160), nullable=False),
        sa.Column("destination", sa.String(80), nullable=False),
        sa.Column("drop_off", sa.String(160), nullable=True),
        sa.Column("drop_off_latitude", sa.Float(), nullable=True),
        sa.Column("drop_off_longitude", sa.Float(), nullable=True),
        sa.Column("price", sa.Numeric(12, 2), nullable=False),
        sa.Column("deposit_percent", sa.Integer(), nullable=False, server_default="30"),
        sa.Column("balance_due_hours", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("refund_cutoff_hours", sa.Integer(), nullable=False, server_default="24"),
        sa.Column("home_pickup_fee", sa.Numeric(12, 2), nullable=True),
        sa.Column("home_pickup_per_km", sa.Numeric(12, 2), nullable=True),
        sa.Column("home_pickup_max_km", sa.Integer(), nullable=False, server_default="40"),
        sa.Column("home_dropoff_fee", sa.Numeric(12, 2), nullable=True),
        sa.Column("home_dropoff_per_km", sa.Numeric(12, 2), nullable=True),
        sa.Column("home_dropoff_max_km", sa.Integer(), nullable=False, server_default="30"),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("price >= 0", name="ck_private_routes_price"),
        sa.CheckConstraint("deposit_percent BETWEEN 0 AND 100", name="ck_private_routes_deposit"),
    )
    op.create_table(
        "private_cars",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("vehicle_id", sa.Integer(), sa.ForeignKey("vehicles.id", ondelete="RESTRICT"), nullable=False,
                  unique=True),
        sa.Column("driver_id", sa.Integer(), sa.ForeignKey("drivers.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.add_column("travel_departures", sa.Column("private_route_id", sa.Integer(),
                                                 sa.ForeignKey("private_routes.id", ondelete="RESTRICT"),
                                                 nullable=True))


def downgrade() -> None:
    op.drop_column("travel_departures", "private_route_id")
    op.drop_table("private_cars")
    op.drop_table("private_routes")
