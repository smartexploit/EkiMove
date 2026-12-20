"""Private trips arranged by chatting with a listed driver.

Revision ID: 20261220_0040
Revises: 20261220_0039
"""

import sqlalchemy as sa
from alembic import op

revision = "20261220_0040"
down_revision = "20261220_0039"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("drivers", sa.Column("private_listed", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("travel_departures", sa.Column("private_request_id", sa.Integer(), nullable=True))
    op.create_index("ix_travel_departures_private_request_id", "travel_departures", ["private_request_id"])
    op.create_table(
        "private_requests",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("passenger_user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("driver_id", sa.Integer(), sa.ForeignKey("drivers.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("origin", sa.String(80), nullable=False),
        sa.Column("destination", sa.String(120), nullable=False),
        sa.Column("wanted_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("seats", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(12), nullable=False, server_default="open"),
        sa.Column("offer_price", sa.Numeric(12, 2), nullable=True),
        sa.Column("offer_departs_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("offer_pickup", sa.String(160), nullable=True),
        sa.Column("booking_id", sa.Integer(), sa.ForeignKey("travel_bookings.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("status IN ('open', 'offered', 'booked', 'declined', 'cancelled')",
                           name="ck_private_requests_status"),
        sa.CheckConstraint("seats BETWEEN 1 AND 4", name="ck_private_requests_seats"),
    )
    op.create_index("ix_private_requests_passenger_user_id", "private_requests", ["passenger_user_id"])
    op.create_index("ix_private_requests_driver_id", "private_requests", ["driver_id"])
    op.create_table(
        "private_request_messages",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("request_id", sa.Integer(), sa.ForeignKey("private_requests.id", ondelete="CASCADE"),
                  nullable=False),
        sa.Column("sender_user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_private_request_messages_request_id", "private_request_messages", ["request_id"])


def downgrade() -> None:
    op.drop_index("ix_private_request_messages_request_id", table_name="private_request_messages")
    op.drop_table("private_request_messages")
    op.drop_index("ix_private_requests_driver_id", table_name="private_requests")
    op.drop_index("ix_private_requests_passenger_user_id", table_name="private_requests")
    op.drop_table("private_requests")
    op.drop_index("ix_travel_departures_private_request_id", table_name="travel_departures")
    op.drop_column("travel_departures", "private_request_id")
    op.drop_column("drivers", "private_listed")
