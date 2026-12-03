# ZIP Upload Guide

Upload from **ZIP Manager**, the chat paperclip (**Upload ZIP**), drag & drop on the composer, or **Import ZIP into project** in the workspace.

## Processing
1. Size check (`ZIP_MAX_UPLOAD_MB`, default 4 MB on Vercel because of the 4.5 MB request-body limit; self-hosted can raise it).
2. Archive validation (must be a real ZIP).
3. For each entry: **ZIP Slip** check (no `..`, absolute paths, drive letters, NUL bytes), **symlinks skipped**, per-file limit (`ZIP_MAX_FILE_MB`), total extracted size (`ZIP_MAX_EXTRACTED_MB`), entry count (`ZIP_MAX_ENTRIES`), compression-ratio check against ZIP bombs; junk like `node_modules`, `.git`, `__MACOSX` is skipped.
4. A common single top-level folder is stripped.
5. Files are stored in the project (database), then analysed: file tree, primary language, frameworks, package manager, scripts, entry points.

**Files from a ZIP are never executed automatically.** Commands only run when you or the agent explicitly run them in the sandbox.

The result card shows extracted/skipped counts, the analysis and the tree. Every upload is logged in **Upload history** (including rejected ones and the reason).
