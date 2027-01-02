# Contributing

Thanks for wanting to help. Bug reports, reduced test cases and pull requests
are all welcome.

## Reporting a bug

Open an issue with the version (`blood-browser --version`), the command or
script you ran, what you expected and what happened. A small HTML file that
shows the problem is the most useful thing you can send. For anything
security-related, follow [SECURITY.md](SECURITY.md) instead.

## Building and testing

Build from source as in the [README](README.md#build-from-source):

```sh
./install.sh doctor
./install.sh build
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how the code is laid
out. Before sending a change, run the smoke test against your build:

```sh
node tests/smoke/smoke.mjs "$HOME/.local/bin/blood-browser" --js
```

and the tests next to the code you changed (most directories under `tests/`
have a README that says how to run them). [docs/CONFORMANCE.md](docs/CONFORMANCE.md)
explains the public suites (web-platform-tests, test262, Playwright, Puppeteer,
Selenium).

### Page state and the compiler's type graph

After `./install.sh toolchain`, with `~/.blood/bin` on PATH, run
`python3 tools/type_graph_room.py` for the remaining visits on the
page-state probes. PR checks use `--minimum-only`: one cold check to
prove at least 200 spare visits, then a binary search only if below
that floor. Use `--floor N` to change the threshold locally.

Blood 0.0.21 can report `second_class_closure` far from a new field
when a closure check exceeds 4,096 visits. The script adds distinct
one-byte types to `Host.view.spec` in a temporary workspace. It measures
the selected definitions, not every query; still run the cold build.
Repeated generic arguments in different structs can count separately.
For common integer indexes see [base/index.blood](pkg/base/index.blood).
Recheck the probe targets and limit when upgrading Blood.

## Pull requests

- Keep a pull request to one change, with a test when you can.
- Say what you measured if it's about speed or memory, and against which
  Chrome.
- Don't commit fetched test suites, recorded pages or build output.

By contributing you agree that your work is released under the
[MIT licence](LICENSE).
