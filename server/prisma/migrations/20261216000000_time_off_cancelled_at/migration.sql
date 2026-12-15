-- When a worker withdrew a time-off request, so the worker app can show it on the request's history.
-- Requests cancelled before this change keep an empty date.
ALTER TABLE "TimeOff" ADD COLUMN "cancelledAt" TIMESTAMP(3);
