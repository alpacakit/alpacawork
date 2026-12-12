# Deliverable commands and HTTP routes

Use the usual command credentials and restore identity. Every write takes
`X-Alpacawork-Op-Id`. The CLI generates one unless you pass `--op-id`.
Retry with the same metadata and file contents. A task Run can omit
`--task` when working on its own task.

| CLI after `alpacawork` | HTTP |
| --- | --- |
| `deliverable declare --task "$task" --name Preview` | `POST /api/commands/deliverable/declare` |
| `deliverable add D12 --file view.png=wide` | `POST /api/commands/deliverable/add` |
| `deliverable update D12 --name Desktop` or `--restore` | `POST /api/commands/deliverable/update` |
| `deliverable drop D12 --reason "Merged into D14"` | `POST /api/commands/deliverable/drop` |
| `deliverable get --task "$task" --checks` | `GET /api/commands/deliverable/get?task=<task>&checks=true` |
| `deliverable get D12@3` | `GET /api/commands/deliverable/get?id=D12&version=3` |
| `deliverable get D12 --versions --only marked` | `GET /api/commands/deliverable/get?id=D12&versions=true&only=marked` |
| `deliverable get D12 --from 2 --to 3` | `GET /api/commands/deliverable/get?id=D12&from=2&to=3` |
| `deliverable export D12@3 --to preview` | `GET /api/commands/deliverable/export?id=D12@3` |
| `task checklist link --item C4 D12` with optional `--remove` | `POST /api/commands/task/checklist/link` |
| `task checklist ok --item C4 --saw D12@3 --note "Fits"` | `POST /api/commands/task/checklist/ok` |
| `task checklist ng --item C4 --saw D12@3 --note "Clipped" --evidence cut.png=cut` | `POST /api/commands/task/checklist/ng` |

The positional deliverable maps to `id` for deliverable commands and
`deliverable` for checklist links. History accepts `before`, `limit` and
`selected`. Omit the version to read the latest frame. Export returns a
manifest of whole files. The CLI exports into a new or empty directory and fetches each
file by its URL-encoded label using
`GET /api/deliverables/D12/versions/3/parts/wide`. The same route supports
a single HTTP byte range and `?download=1`.

## Uploads

Send JSON for commands without files. For a version with files or a
verdict with evidence, send one `multipart/form-data` request. The text
field `input` holds JSON. Attach one binary field per file, named `file0`,
`file1` and so on in metadata order. Skip non-file parts when numbering.
Each file is subject to the workspace attachment limit. The CLI caps
combined file data at 500 MiB. The receiver allows 512 KiB of multipart
metadata and caps the entire request at 501 MiB.

For example, the following input takes two files. The CLI accepts
`--based-on D12@2 --file view.png=wide --change-file cut.png=cut@wide:0,0,90,40 --addresses C4`.
Use `--new Preview --task "$task"` in place of the ID and base to create a
deliverable with its first version.

```json
{
  "id": "D12",
  "basedOn": "D12@2",
  "addresses": ["C4"],
  "parts": [
    { "kind": "file", "role": "whole", "label": "wide", "path": "view.png" },
    { "kind": "file", "role": "change", "label": "cut", "path": "cut.png",
      "source": { "label": "wide", "area": [0, 0, 90, 40] } }
  ]
}
```

Verdicts keep the existing item version and generation pins. Repeat
`--saw` for multiple subjects. The evidence option
`--evidence 'cut.png=cut@D12@3#wide:0,0,90,40>D15'` adds the following
fields to the verdict input and sends the crop as `file0`. Omit `target`
to select evidence by item and label. Omit `source` for a whole file.

```json
{
  "saw": ["D12@3"],
  "evidence": [
    { "label": "cut", "path": "cut.png", "target": "D15",
      "source": { "version": "D12@3", "label": "wide", "area": [0, 0, 90, 40] } }
  ]
}
```

The server computes digests from the submitted bytes. Neither JSON byte
arrays nor client-provided blob references can supply file contents.
