"""Rides can be paid with Paystack's checkout.

Revision ID: 20261222_0045
Revises: 20261222_0044
"""

from alembic import op

revision = "20261222_0045"
down_revision = "20261222_0044"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint("ck_payments_method", "payments", type_="check")
    op.create_check_constraint("ck_payments_method", "payments",
                               "method IN ('bank_transfer', 'interswitch', 'paystack')")


def downgrade() -> None:
    op.execute("UPDATE payments SET method = 'bank_transfer' WHERE method = 'paystack'")
    op.drop_constraint("ck_payments_method", "payments", type_="check")
    op.create_check_constraint("ck_payments_method", "payments", "method IN ('bank_transfer', 'interswitch')")
