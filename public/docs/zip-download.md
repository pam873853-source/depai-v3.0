# ZIP Download Guide

**Download ZIP** is available after agent runs, in the project menu, Projects table and ZIP Manager. **Preview Files** shows exactly what will be included and excluded first.

The export keeps the folder structure and automatically **excludes**: `.env*` (except `.env.example`), private keys (`*.pem`, `*.key`, `id_rsa`…), credential files, `node_modules`, `.git`, build caches (`.next`, `dist` caches, `__pycache__`, `.venv`…). Each export is logged in **Download history** with file count, size, SHA-256 and the number of excluded files.
