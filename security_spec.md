# TaskFlow Firestore Security Specification

## 1. Data Invariants
1. **Singleton Admin Bootstrap**: `/meta/workspace` may be created once when it does not yet exist, atomically alongside the first `/users/{uid}` document with `role == 'admin'`. Once created, `/meta/workspace` is immutable (`update`/`delete` forbidden), permanently blocking public admin self-registration.
2. **PII Isolation (`users`)**: User documents contain PII (`email`). `get` is restricted to `isOwner(userId)` or `isAdmin()`, and `list` is restricted to `resource.data.uid == request.auth.uid || isAdmin()`.
3. **Zero Privilege Escalation**: Employees cannot modify `role`, `status`, `email`, `employeeId`, `department`, `designation`, `joiningDate`, `uid`, or `createdAt` on `/users/{userId}`—only `name` and `updatedAt`. Active Admins may update `role` (e.g., `admin`, `employee`, `Manager`, `Team Lead`, `Engineer`) and profile fields on other user accounts (`userId != request.auth.uid`), never demoting their own account. Inactive users (`status != 'Active'`) lose all read/write permissions immediately.
4. **Task Assignment & Terminal State Locking**: Only active Admins can create, reassign, edit metadata, or delete tasks. Assigned active Employees can read their assigned tasks (`resource.data.assignedTo == request.auth.uid`) and update ONLY `status`, `progress`, and `updatedAt`, provided the task has not already reached the terminal `'Completed'` state (Admins retain override capability).
5. **Master Gate on Sub-Resources**: Task comments (`/tasks/{taskId}/comments/{commentId}`) and activity records (`/taskActivities/{activityId}`) validate parent task existence and membership (`get(/databases/$(database)/documents/tasks/$(taskId))`) before allowing writes.
6. **Strict Schema & Server Timestamps**: Every write enforces `keys().hasAll(...)` + `keys().hasOnly(...)`, strict types, string `.size()` bounds, numeric range `[0, 100]` for progress, `isValidId()` path validation, and `createdAt == request.time` / `updatedAt == request.time`.
7. **Non-PII Workspace Directory (`/directory/{userId}`)**: Contains only `{ uid, name, role, designation, status, updatedAt }` with zero PII (`email` omitted). Employees can list only `Active` directory records, and non-admins can only sync their own directory document if all fields strictly match their trusted `/users/{uid}` record.
8. **Private Meetings & Room Presence (`/meetings/{meetingId}` & `/participants/{uid}`)**: Both active Admins and Employees can create meetings with a unique `meetingCode` and bounded `participantIds`. Only invited participants (`request.auth.uid in resource.data.participantIds`) or Admins can read meetings, and only invited participants can join/leave/record/chat in a room. Only the creator or an Admin can edit scheduled metadata or delete a meeting. Completed meetings lock room and detail mutations (except MoM status regeneration or Admin delete).
9. **Protected Transcripts & AI MoM (`/transcripts/{segmentId}` & `/mom/latest`)**: Only invited participants or Admins can view transcripts and MoM. Transcript segments are immutable after creation (`update: false`). MoM documents may only be created/updated when the parent meeting has `status == 'Completed'`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Task List**: Unauthenticated client runs `list` on `/tasks` -> `PERMISSION_DENIED`.
2. **Public Admin Self-Registration**: Authenticated user attempts to create `/users/{uid}` with `role: "admin"` after `/meta/workspace` already exists -> `PERMISSION_DENIED`.
3. **Role Escalation Update**: Authenticated employee updates `/users/{uid}` with `{ role: "admin" }` -> `PERMISSION_DENIED`.
4. **Shadow Field Injection**: User includes an unexpected ghost key (e.g., `isSuperAdmin: true`) in `/tasks/{taskId}`, `/meetings/{meetingId}`, or `/users/{uid}` -> `PERMISSION_DENIED`.
5. **Email Spoofing / Non-Admin UID Admin Access**: Authenticated user with any email (even verified) whose `/users/{uid}` document does not exist or has `role != 'admin'` or `status != 'Active'` attempts admin read/write -> `PERMISSION_DENIED`.
6. **PII Blanket Read**: Employee calls `get` on another user's `/users/{otherUid}` -> `PERMISSION_DENIED`.
7. **Task Scrape (`list` without constraint)**: Employee runs unfiltered `list` on `/tasks` without `where("assignedTo", "==", uid)` -> `PERMISSION_DENIED`.
8. **Unauthorized Task Reassignment**: Employee updates `assignedTo` or `priority` or `dueDate` on a task assigned to them -> `PERMISSION_DENIED`.
9. **Terminal State Bypass**: Employee attempts to change `status` or `progress` on a task whose existing `status == "Completed"`, or re-open a `Completed` meeting -> `PERMISSION_DENIED`.
10. **Progress Out-of-Bounds / Type Poisoning**: Employee updates `progress: 150` or `progress: "100"` or a 10KB `title` -> `PERMISSION_DENIED`.
11. **ID Poisoning**: Client writes to `/tasks/invalid$id!with/slash` or a 200-char document ID -> `PERMISSION_DENIED`.
12. **Client-Forged Timestamp / Uninvited Meeting Access**: Uninvited employee attempts to `get`/`list` a private meeting, join the room, read `/transcripts`, or read `/mom` -> `PERMISSION_DENIED`.
