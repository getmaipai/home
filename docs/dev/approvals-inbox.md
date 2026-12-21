# Approval inbox

Pending confirmation cards appear in the signed-in person's Activity page under “Waiting on you.” Each row shows the stored prompt and opens its source conversation, where the existing confirmation card remains answerable through the normal turn path. The backend projects only open, unexpired confirmation asks belonging to that conversation's asked person; temporary conversations are not persisted and therefore do not appear.

The Activity response is the shared source for the inbox and rail count. `approvalInboxOrder` filters by actor and expiry and sorts by the nearest expiry first. `approvalBadge` formats the count for the shipped navigation badge.
