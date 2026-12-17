-- Add DELIVERED state to NotificationStatus for monotonic delivery-status callbacks:
-- QUEUED -> SENT | DELIVERED | FAILED
-- SENT   -> DELIVERED | FAILED
-- DELIVERED / FAILED are terminal (out-of-order SENT never overwrites DELIVERED or FAILED)
ALTER TYPE "NotificationStatus" ADD VALUE IF NOT EXISTS 'DELIVERED';
