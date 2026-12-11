## Getting started

1. Run `npm install` to install dependencies.
2. Copy `config.example.yaml` to `config.yaml` and adjust the window rules and paths.
3. Use `node src <command>` or `npm start -- <command>`.
4. Look into the `examples` directory for additional usage samples.

Run `npm test` to execute the vitest test suite. Tests cover pure helper functions extracted from placement, windows, store, fancyzones, monitors, geometry, window-match, scale, and stats modules. Functionality heavily depends on a Windows 11 environment with FancyZones enabled, so many scripts will not work on other platforms.

## Next steps

- Study the modules in `src/lib/` -- all main features are implemented there.
- Explore `config.example.yaml` to learn how rules are defined and how FancyZones monitors are referenced.
- Review `examples/*.js` for practical code snippets.
