# Log

Append-only record of operations on the wiki — one entry per ingest or filed
answer, newest at the bottom. Each entry notes what changed (pages created or
updated) so the history is readable without diffing git.

Format (one entry per operation):

```
## <ISO-8601 timestamp> — <operation> — <short title>
- created: [[Page A]], [[Page B]]
- updated: [[index]], [[Some Entity]]
```

_No operations yet._
