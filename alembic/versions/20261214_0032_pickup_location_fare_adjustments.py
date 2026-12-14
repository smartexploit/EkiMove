"""Passenger live location until pickup, and agreed extra charges (fare adjustments).

Revision ID: 20261214_0032
Revises: 20261213_0031
"""

from alembic import op
import sqlalchemy as sa

revision = "20261214_0032"
down_revision = "20261213_0031"
branch_labels = None
depends_on = None

OLD_KINDS = ("kind IN ('trip', 'cancellation_fee', 'payout', 'payout_reversal', 'adjustment', 'travel', "
             "'hold', 'hold_release')")
NEW_KINDS = ("kind IN ('trip', 'cancellation_fee', 'payout', 'payout_reversal', 'adjustment', 'travel', "
             "'hold', 'hold_release', 'extra_fare')")


def upgrade() -> None:
    with op.batch_alter_table("rides") as batch:
        batch.add_column(sa.Column("passenger_latitude", sa.Float(), nullable=True))
        batch.add_column(sa.Column("passenger_longitude", sa.Float(), nullable=True))
        batch.add_column(sa.Column("passenger_accuracy_m", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("passenger_location_at", sa.DateTime(timezone=True), nullable=True))
    op.create_table(
        "fare_adjustments",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("ride_id", sa.Integer(), sa.ForeignKey("rides.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("driver_id", sa.Integer(), sa.ForeignKey("drivers.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("passenger_user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("reason", sa.String(24), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("amount", sa.Numeric(12, 2), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="requested"),
        sa.Column("payment_reference", sa.String(120), nullable=True, unique=True),
        sa.Column("confirmed_by_user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=True),
        sa.Column("requested_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("responded_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("status IN ('requested', 'accepted', 'declined', 'cancelled', 'paid')",
                           name="ck_fare_adjustments_status"),
        sa.CheckConstraint("reason IN ('extra_stop', 'changed_destination', 'heavy_luggage', 'long_wait', 'bad_road')",
                           name="ck_fare_adjustments_reason"),
        sa.CheckConstraint("amount > 0", name="ck_fare_adjustments_amount"),
    )
    for column in ("ride_id", "driver_id", "passenger_user_id", "status"):
        op.create_index(f"ix_fare_adjustments_{column}", "fare_adjustments", [column])
    with op.batch_alter_table("bank_deposits") as batch:
        batch.add_column(sa.Column("fare_adjustment_id", sa.Integer(), nullable=True))
        batch.create_foreign_key("fk_bank_deposits_fare_adjustment_id", "fare_adjustments",
                                 ["fare_adjustment_id"], ["id"], ondelete="RESTRICT")
        batch.create_index("ix_bank_deposits_fare_adjustment_id", ["fare_adjustment_id"])
    with op.batch_alter_table("earning_entries") as batch:
        batch.drop_constraint("ck_earning_entries_kind", type_="check")
        batch.create_check_constraint("ck_earning_entries_kind", NEW_KINDS)


def downgrade() -> None:
    with op.batch_alter_table("earning_entries") as batch:
        batch.drop_constraint("ck_earning_entries_kind", type_="check")
        batch.create_check_constraint("ck_earning_entries_kind", OLD_KINDS)
    with op.batch_alter_table("bank_deposits") as batch:
        batch.drop_index("ix_bank_deposits_fare_adjustment_id")
        batch.drop_constraint("fk_bank_deposits_fare_adjustment_id", type_="foreignkey")
        batch.drop_column("fare_adjustment_id")
    for column in ("status", "passenger_user_id", "driver_id", "ride_id"):
        op.drop_index(f"ix_fare_adjustments_{column}", table_name="fare_adjustments")
    op.drop_table("fare_adjustments")
    with op.batch_alter_table("rides") as batch:
        batch.drop_column("passenger_location_at")
        batch.drop_column("passenger_accuracy_m")
        batch.drop_column("passenger_longitude")
        batch.drop_column("passenger_latitude")
