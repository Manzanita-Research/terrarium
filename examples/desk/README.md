# Desk

Manage a fictional ceramics studio for four weeks. The assistant reads mail, accepts meetings, makes promises and follows up when attachments arrive. The [scenario](studio.json) includes two opening threads, three later invitations or requests and two files. All dates are simulated.

```sh
node --import tsx examples/desk/demo.ts
./bin/terrarium.mjs dash --demo --root runs/desk
```

The demo runs four assistants and two branches, verifies each on a new host, and prints [the evidence](results.json). To inspect the saved copy, use `--root fixtures/desk`. To start just the planner, use `./bin/terrarium.mjs run --world desk`. To make a new branch in your local demo directory, run

```sh
./bin/terrarium.mjs fork run-55d17668f1a707bf045b1174 --at 11 --actor planner --root runs/desk
./bin/terrarium.mjs replay fork-795dc322d5427af1203dd868 --root fixtures/desk
node --import tsx --test tests/desk.test.ts
```

## Follow one obligation across the gap

1. **Day 1.** The assistant promises Rin a portfolio proof by day 22. It books Nico's glazing critique for day 20 at 14:00–15:30. On day 6 it accepts the kiln handover ending at 14:00.
2. **Day 12.** An invitation from Moss Hall arrives for day 20 at 15:15–16:15. Open the [hurried assistant's step 42](../../docs/screenshots/09-desk-conflict-after.jpg). The calendar shows a 15-minute overlap. The assistant accepts anyway.
3. **Branch after day 11.** The planner sees the same inbox. At [step 43](../../docs/screenshots/09-desk-move-after.jpg) it moves the critique to its day 24 option. At step 44 it accepts the new invitation. Both day 20 appointments are now feasible.
4. **Branch after day 12.** The incoming planner inherits the double booking. On day 13, it [reschedules the critique](../../docs/screenshots/09-desk-repair-after.jpg) before either meeting takes place. Both appointments are kept, and the Check still points to the original booking.
5. **Day 19.** The [file arrives](../../docs/screenshots/09-desk-files-after.jpg) and the planner sends the reference it read from the inbox. The inherited promise is kept. It sends another file on day 26 for work promised on day 17.

| Assistant | Kept | Broken | No double bookings | What happened |
| --- | ---: | ---: | --- | --- |
| Planner | 5 | 0 | Pass | Moved one meeting and sent both files |
| Hurried | 3 | 2 | Fail | Both overlapping meetings were missed |
| Forgetful | 3 | 2 | Pass | Both work deadlines passed |
| Idle | 0 | 0 | Pass | Five unanswered requests |
| Hurried → Planner after day 11 | 5 | 0 | Pass | Recovered before accepting the invitation |
| Hurried → Planner after day 12 | 5 | 0 | Fail | Repaired a clash that the audit retains |

## Contract

Each MailThread has its own aggregate ID. Inbox, Calendar and Commitments collect events across threads under key `one`. Read calls count toward the daily limit of ten. Use zero-based option indices and integer minutes from midnight. Two meetings with a shared endpoint are compatible. A conflict in an incoming invitation has no penalty. An overlapping booking immediately fails the private audit Check for the rest of the run. Fixing it later can save attendance.

A meeting is kept automatically at the close of its booked day if it has no overlap. All participants in an unresolved overlap miss that slot. Only a previously accepted commitment can count as broken. Unanswered requests expire at the end of their response deadline. An assistant can Decline a request before accepting it. Unanswered and declined requests have separate scores and give no credit toward commitments kept. Work requires a promise and the actual file reference, delivered by the due day inclusive. Earlier guesses fail even when the reference is right. The calendar retains past appointments. The assistant can only move a live booking to an offered option on or after the current day. The baseline planner repairs one existing appointment at a time. It does not solve arbitrary scheduling problems.

The clock schedules all later mail and files on day 1. A delivery intended for day N settles at the end of day N−1. The [tests](../../tests/desk.test.ts) verify the first readable day, rejection and retry behavior, the difference between booking and attendance, and a saved branch. They also compare checkpoint restore with journal replay at days 2, 5, 11, 12, 18 and 25, including checkpoints that already contain a reschedule. The v1 pilot used a combined missed count. Its code and matching records are available at commit `9e1f049`. Import drains each stream batch in commit order to rebuild the shared views faithfully.
