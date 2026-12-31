# VPS Smooth GitHub Action

VPS Smooth statically audits saved probe reports, Linux tuning files and SSH client configurations. It never runs the scripts under review, follows SSH includes or connects to the hosts in a report.

After checkout, use the local action in a VPS Smooth workflow.

```yaml
- uses: ./
  id: audit
  with:
    working-directory: tuning
    profile: oci-amd-micro
    client-os: windows
    fail-on: warning
```

For another repository, use `kenxu888/vps-smooth@v0.1.0` once the release is tagged.

## Selecting files

The action searches inside `GITHUB_WORKSPACE` or the specified `working-directory`. Discovery skips symlinks, Git metadata, dependencies and previous reports.

| Input kind | Automatic discovery |
| --- | --- |
| Probe | `*probe*.json` and `vps-smooth*.json` matching the core `HostProbeReport` shape |
| Sysctl | `*vps-smooth*.conf` and `apply.sh` containing a VPS Smooth marker |
| SSH | `ssh_config`, `*.sshconfig` and `.ssh/config` |

Use `files` for comma-separated or newline-separated paths to files or directories. Explicit paths also accept other `.json` probes and `.conf` or `.sh` tuning files. A malformed probe selected explicitly, an empty audit or a path outside the workspace fails the step even with `fail-on: none`.

## Reading the results

The overall score is the rounded mean of per-file scores. Core supplies each probe score. Configurations start at 100 and lose 25 points per error and 10 per warning, down to zero. Grades A through D start at 90, 80, 70 and 60. Lower scores receive F.

The `fail-on` threshold applies to every finding independently of the score. It defaults to `error` and also accepts `warning`, `info` or `none`. The action publishes the score, grade, three counts and `passed` before exiting. The `report-json-path` and `report-markdown-path` outputs point to files under `.vps-smooth-tmp/` in the workspace.

Use `locale: zh` for Chinese or the default `en` for English. Set `write-summary` or `annotate` to `false` to disable job summaries or workflow annotations. To update a single comment per pull request, enable `comment-pr` and supply `github-token` with permission to write pull request comments. Fork workflows can have read-only permissions.

## Building

After installing workspace development dependencies and building core and generator, run `npm run -w @vps-smooth/action build`. Commit the resulting `packages/action/dist/action.cjs` with source changes. The Node 20 runner needs no installation step.
