"""Holiday travel: shared seats or the whole car (a private trip).

Revision ID: 20261218_0035
Revises: 20261218_0034
"""

import sqlalchemy as sa
from alembic import op

revision = "20261218_0035"
down_revision = "20261218_0034"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("travel_departures", sa.Column("private_price", sa.Numeric(12, 2), nullable=True))
    op.create_check_constraint("ck_travel_departures_private_price", "travel_departures",
                               "private_price IS NULL OR private_price >= 0")
    op.add_column("travel_bookings", sa.Column("trip_type", sa.String(8), nullable=False,
                                               server_default="shared"))
    op.create_check_constraint("ck_travel_bookings_trip_type", "travel_bookings",
                               "trip_type IN ('shared', 'private')")


def downgrade() -> None:
    op.drop_constraint("ck_travel_bookings_trip_type", "travel_bookings", type_="check")
    op.drop_column("travel_bookings", "trip_type")
    op.drop_constraint("ck_travel_departures_private_price", "travel_departures", type_="check")
    op.drop_column("travel_departures", "private_price")
