# Offline references

Run `gandi refs` against the directory containing a Gandi source project. It reads local files only. It does not execute scripts, compile effects, connect to a browser, follow directory links or open resource paths named in the project.

```sh
gandi refs game --check
gandi refs game "variable:score"
gandi refs game "HUD.ui.json"
gandi refs game "shader:tide.glsl"
```

Use the first command before a push. Check `unresolved` and `errors` for the relative file, line and column of a problematic reference or syntax error. Run `gandi push game --dry-run` for the editor's full DSL and content checks. A clean static index alone cannot verify whether a script runs in the right scene or order.

## Reading the result

- `summary` counts the whole folder, including when the query selects just one effect. Without a query, `symbols` lists declarations and `edges` lists all resolved uses.
- A query matches a literal substring of a relative path, name or `kind:name`, ignoring case. `matches` lists matching declarations. `incoming` gives uses of those names and of the selected files. `outgoing` gives the dependencies of matching files. `edges` is the union of these sets. `impact` lists other files reachable by following dependent files backwards.
- An edge points from `from` to `to`. Source `line` and `column` start at one. `targetLine` identifies a definition or its containing file. Check `action` for reads, writes, effects and broadcasts. A broadcast send also has a dispatch edge for each statically identifiable receiver.
- `cycles` lists mutually dependent file groups. A broadcast loop may be intentional. A group containing UI slot includes deserves a closer look before mounting.
- `--check` sets `ok` to false if the entire folder contains errors or missing references, even with a query. `dynamic` is separate. A computed costume, clone tag or event-dependent UI selector needs a runtime test.

## Coverage and limits

The analyzer recognizes common DSL declarations, scoped variables and lists, broadcasts, named procedures, sprites, costumes, backdrops, sounds, UI calls, effect bindings, GLSL parameters and texture sources. It inspects SVG `gandi-ui` metadata and nested `.ui.json` children, including named nodes, slots, images, inline icons and variable bindings. Prefer stable names in mount calls. A reference such as `shop/Buy` can then point to its original design.

The index works on recognized static conventions. Code under `代码/` is treated as project resources. IDs assigned during play, shared libraries outside the folder, custom extension arguments, arbitrary transformations of names and generated UI elements cannot always be resolved. File cycles and impact describe possible structural dependencies. They do not predict execution order or prove that changes are safe.
