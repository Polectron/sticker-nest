# Sticker Nest

A browser-based sticker sheet editor. Import transparent PNG artwork, trace the visible silhouette, choose a physical sticker size, arrange copies on a paper sheet, and export a transparent PNG for printing.

Built with Vue 3, TypeScript, Vite, Tailwind CSS, and shadcn-vue. shadcn-vue components are generated locally in `src/components/ui` so they can be customized alongside the editor.

## Run locally

```sh
npm install
npm run dev
```

Check the production build with `npm run build`.

## First-version behavior

- Paper presets: A3, A4, Legal, and Letter, in portrait or landscape.
- Measurements can be displayed in millimetres, centimetres, or inches. Geometry is stored in millimetres.
- Imported PNGs are traced automatically and added as one copy at 50 mm wide with the aspect ratio preserved. Change a selected sticker's width or height in the editor, or adjust its copy count in the Copies panel; copies of the same image share a size. If the packer cannot place an import, a dialog lists its dimensions and explains the likely layout issue. Global alpha-threshold and cutline-offset settings apply to every image; the default cutline offset is 2 mm.
- The Copies panel groups placements by source image. Edit a count to nest more or remove extra copies, or delete the whole group with its trash button. Duplicate, paste, and Fill remaining space update the same group counts.
- Select an image on the canvas to drag it, resize from its handles, change its dimensions, rotate it with the angle field or canvas handle, flip it, or delete it. Right-click a sticker to mirror it, rotate it by 90 degrees, duplicate a chosen number of copies, or fill the remaining sheet space with copies.
- Copy and paste selected stickers with Ctrl/Cmd+C and Ctrl/Cmd+V. Paste and duplicate repack the current sheet with the requested copies, moving existing stickers only when all existing stickers still fit; any copies that do not fit are reported in the status bar.
- Undo and redo sticker edits with the toolbar buttons, Ctrl/Cmd+Z and Ctrl/Cmd+Y; Ctrl/Cmd+Shift+Z also redoes.
- Global alpha threshold and cutline offset controls live in the document panel. Changing the threshold retraces all loaded images; changing the offset updates every cutline.
- Four corner registration marks reserve hatched no-go areas for the packer. Defaults are 20 mm mark length and 15.88 mm inset; length can be set from 5–20 mm and inset from 10–84 mm.
- Auto arrange can use classic SVGNest packing or the experimental Planck.js physics simulation. In Planck mode, unselected stickers continuously fall and settle at the sheet bottom; the selected sticker is held still for editing. Only pressing Auto arrange runs the visible paper through three cycles of two rotations, five seconds of horizontal shaking, and five seconds of vertical shaking. New stickers spawn at randomized positions near the sheet center and enter the live physics simulation without triggering auto arrange. Concave cutlines are decomposed into convex Planck fixtures with poly-decomp-es; the collision-fixture overlay can show those pieces. SVGNest keeps its advanced rotation, concavity, and curve-tolerance settings. Fill remaining space estimates a conservative batch of the selected sticker from usable sheet area after margins, registration reservations, and existing cutline bounding boxes. Packing failures and partial fits are explained in a dialog.
- PNG export renders the artwork at 300 DPI on a transparent paper-sized canvas, without cutlines or registration marks. After export, a dialog shows the artwork's visible-pixel bounds in the selected unit; use those dimensions in Silhouette because it trims transparent margins on import.

This is an early prototype. Tracing uses the largest connected silhouette. SVGNest is a heuristic optimizer, not a guarantee of a globally optimal layout; its concave-area mode may take longer to converge.
