# BIM-5D web viewer - source code

This is the complete source of the web viewer served from this repository (GitHub Pages), published under the
GNU Affero General Public License v3.0 (see ../LICENSE), as required by the xeokit SDK it uses
(https://github.com/xeokit/xeokit-sdk, AGPL-3.0).

- apps/web: the viewer page (vite + TypeScript). Build it with npm install and npx vite build in apps/web,
  inside a workspace that also holds the other folders here.
- apps/studio/..., packages/schema/...: shared code the viewer imports (data format, 4D schedule, colours).

The viewer holds no project data: visitors read the private data repository with their own read-only token.
