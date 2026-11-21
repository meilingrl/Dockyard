# Next direction after A4: agreed requirements

Agreed with the user on 2026-11-22 (requirements session, run alongside A4). This is input for the main agent to fold into [roadmap](../roadmap.md); it does not change task status there. The B decisions refer to the B0 draft [recovery contract](https://github.com/meilingrl/Dockyard/blob/docs/b0-recovery-contract/docs/recovery-contract.md) (branch `docs/b0-recovery-contract`, draft PR #4) and confirm or adjust it. They do not replace it.

## 1. Confirmed decisions (2026-11)

### B0–B2: recoverable delete, move

| # | Decision | Relation to B0 draft |
|---|---|---|
| B-1 | The first real migration is **emptying a Mac folder onto the Pi data disk** (Mac → Pi move). Pi↔Pi, Pi→Mac and same-device reorganising are not first-wave needs. | New input |
| B-2 | Mac → Pi move: copy, verify byte for byte, confirm the source has not changed, then put the Mac source into the **macOS system Trash**. Dockyard never permanently deletes it. The user frees space by emptying the Trash in Finder. | Confirms §1/§2 |
| B-3 | Every item Dockyard puts in the Mac Trash must be restorable **from inside Dockyard**, including items renamed because of a name clash in the Trash. The fallback (`shell.trashItem` with "Put Back in Finder" for some items) is **not accepted**. If neither helper (Swift CLI or python3+ctypes) works, B1-local is blocked and the main agent comes back to the user. | Answers §7 Q3 (recommended option) |
| B-4 | Pi data disk trash location: **`/srv/pi5-data/.Trash-1001`** (freedesktop-standard topdir trash, 0700, owner piadmin). | Answers §7 Q2, option (a) |
| B-5 | That directory needs sudo once. **The agent may run it after the user approves the exact command in chat.** Before running it, show the command and what it changes. The approval covers only that command. | New input |
| B-6 | Name conflicts are resolved by **automatic keep-both**, with no prompt: the new item gets a Finder-style name `name 2.ext` (then `name 3.ext`, and so on; see B-12). This applies to the move destination **and** to trash restore when the original name is taken. The task result lists every renamed item (original name → final name). | Answers §7 Q1: auto keep-both is in B1 restore too, not left to B2 |
| B-7 | Replace (even with the old file recoverable) and skip are **not offered for now**. Identical content is still reused and verified, with no rename, as today. | Narrows the roadmap B2 "replace" scope |
| B-8 | Pi trash retention: Dockyard **shows trash size and item dates**. Permanent purge is a later, separate feature, only for items the user selects, with a second confirmation. **No automatic purge and no retention-period deletion.** | Confirms §6. The purge entry is new later scope |
| B-10 | Move pre-check: before anything is copied or trashed, refuse to start when destination free space < total size + **64 MiB** (same margin as the D3 no-space fix, `NO_SPACE_MARGIN`). | New input |
| B-11 | An interrupted or partly failed move lists **two groups** on the result screen: items already moved (Mac source in Trash, each with a restore entry) and items not moved (still on the Mac). Counts only are not enough. | New input |
| B-12 | Keep-both naming is **Finder style**: `name 2.ext`, `name 3.ext`, …; a folder becomes `Photos 2`. Confirmed 2026-11-22. | Settles naming |
| B-13 | A moved or restored **folder** whose name already exists at the destination is **renamed as a whole** (e.g. `Photos 2`). It is never merged into the existing folder; the existing folder is not touched. | Settles folder clash |
| B-9 | B order: **B1-local (Mac Trash + restore) → B2 limited to Mac → Pi move → B1-remote (Pi trash + restore) → other move directions.** | Reorders roadmap B1/B2 so the first migration is ready sooner |

All other B0 rules stay as drafted: same-filesystem no-replace rename only; no fallback to permanent delete or cross-volume copy; `recycle` / `recycle-restore` task kinds; no automatic retry; stop takes effect between items; partially completed tasks keep their restore entries.

### C1: everyday comfort (ranked)

1. **Folder tree sidebar** for Mac and Pi, responsive in large directories.
2. **Previews / thumbnails.** Types: **photos (JPEG/HEIC/PNG/RAW)** and **text / code / PDF**. Video and dataset/model previews are not wanted now.
3. **Finder copy/paste interop** (⌘C in Finder → ⌘V into Dockyard, and back).

### C2: backups, credentials, connection

- **Weekly scheduled backup** of chosen Mac folders to the restic repo on the Pi. A run missed because the Mac was asleep or away runs at the next opportunity. (Behaviour already in the roadmap: retention policy shows a dry-run first; deleting snapshots is never automatic.)
- **restic password moves to the macOS Keychain.** The user keeps an independent copy for restoring on a new machine.
- **Connection wizard has the lowest priority.** One Pi, already set up.

### D1

Long-range note only: Windows and access from outside the home network. No commitments. Revisit after C3.

## 2. Priority order

1. A4 (in progress, unchanged).
2. B1-local: Mac Trash adapter that returns where each item landed, with in-Dockyard restore and auto keep-both on restore.
3. B2 (Mac → Pi move): copy → verify → source unchanged → Mac Trash, with auto keep-both on the Pi side.
4. B1-remote: create `.Trash-1001` (approved sudo), Pi trash and restore, trash usage display.
5. B2, other directions: Pi → Mac, Pi ↔ Pi, same device.
6. C1 folder tree.
7. C2 weekly backup + Keychain.
8. C1 previews (photos, text/code/PDF).
9. C1 Finder copy/paste interop.
10. C2 connection wizard.
11. C3 (CI, release, clean-machine install). The user did not rank it. The main agent places it, after A4 per the roadmap.
12. D1 (long range).

## 3. Open questions

- Trash usage display: on the files view, in settings, or both? Decide in the B1-remote UI review.
- Weekly backup: which folders, which weekday/time, and the notification when a run fails or is skipped. Decide when C2 starts.
- Keychain migration: when the existing 0600 file moves to Keychain, is the old file removed? Removing it is a delete of a credential, so it needs the user's confirmation at C2 time.
- Where C3 sits relative to B/C1 (see priority item 11).

## 4. Explicit non-goals (for this direction)

- Dockyard permanently deleting move sources, or emptying the Mac Trash or the Pi trash on its own.
- Automatic purge by retention period or size cap.
- Replace-on-conflict and skip-on-conflict choices (for now).
- A Dockyard-private `.dockyard-trash` on the Mac; the non-standard `/srv/pi5-data/private/.Trash-1001`.
- Restoring Mac items only through Finder "Put Back" (the B-3 fallback).
- Video and dataset/model previews.
- Daily backup schedule (weekly is enough).
- Windows and external network work before C3.
