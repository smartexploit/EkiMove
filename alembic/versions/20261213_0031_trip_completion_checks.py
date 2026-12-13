"""Trip completion checks, held earnings and driver-paid transfer fees.

Revision ID: 20261213_0031
Revises: 20261127_0030
"""

from alembic import op
import sqlalchemy as sa

revision = "20261213_0031"
down_revision = "20261127_0030"
branch_labels = None
depends_on = None

OLD_KINDS = "kind IN ('trip', 'cancellation_fee', 'payout', 'payout_reversal', 'adjustment', 'travel')"
NEW_KINDS = ("kind IN ('trip', 'cancellation_fee', 'payout', 'payout_reversal', 'adjustment', 'travel', "
             "'hold', 'hold_release')")


def upgrade() -> None:
    with op.batch_alter_table("rides") as batch:
        batch.add_column(sa.Column("completion_check", sa.String(12), nullable=True))
        batch.add_column(sa.Column("completion_note", sa.Text(), nullable=True))
        batch.add_column(sa.Column("completion_distance_m", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("passenger_arrived", sa.Boolean(), nullable=True))
        batch.add_column(sa.Column("passenger_answered_at", sa.DateTime(timezone=True), nullable=True))
        batch.create_index("ix_rides_completion_check", ["completion_check"])
    with op.batch_alter_table("driver_payouts") as batch:
        batch.add_column(sa.Column("fee", sa.Numeric(12, 2), nullable=False, server_default="0"))
    with op.batch_alter_table("earning_entries") as batch:
        batch.drop_constraint("ck_earning_entries_kind", type_="check")
        batch.create_check_constraint("ck_earning_entries_kind", NEW_KINDS)


def downgrade() -> None:
    with op.batch_alter_table("earning_entries") as batch:
        batch.drop_constraint("ck_earning_entries_kind", type_="check")
        batch.create_check_constraint("ck_earning_entries_kind", OLD_KINDS)
    with op.batch_alter_table("driver_payouts") as batch:
        batch.drop_column("fee")
    with op.batch_alter_table("rides") as batch:
        batch.drop_index("ix_rides_completion_check")
        batch.drop_column("passenger_answered_at")
        batch.drop_column("passenger_arrived")
        batch.drop_column("completion_distance_m")
        batch.drop_column("completion_note")
        batch.drop_column("completion_check")
