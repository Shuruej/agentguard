# AgentGuard brand guidelines

![AgentGuard horizontal logo](assets/wordmark-horizontal-light-crop.jpg)

AgentGuard's identity is built around a segmented shield and a single central pivot. The shield represents protection; the separated sections represent controlled execution paths; the central lime pivot represents the policy decision point.

## Core assets

- `assets/wordmark-light.jpg`: horizontal lockup for light backgrounds.
- `assets/wordmark-dark.jpg`: horizontal lockup for dark backgrounds.
- `assets/wordmark-stacked-dark.jpg`: stacked lockup for square placements.
- `assets/app-icon-master.png`: 1024px transparent app-icon master.
- `assets/icon-192.png` and `assets/icon-512.png`: installed-app/PWA icon sizes.
- `assets/favicon.ico`, `assets/favicon-16.png`, `assets/favicon-32.png`, `assets/favicon-48.png`: browser icons.
- `assets/apple-touch-icon.png`: Apple touch icon.
- `assets/icon-monochrome-black.jpg` and `assets/icon-monochrome-white.jpg`: monochrome applications.
- `assets/brand-sheet.jpg`: supplied visual identity specification.

## Color palette

| Token | Hex | Use |
| --- | --- | --- |
| Obsidian | `#070709` | Primary dark canvas and app icon background |
| Deep charcoal | `#141517` | Secondary dark surfaces |
| Off-white armor | `#F4F3EF` | Primary light mark and light surfaces |
| Acid lime | `#D5FF66` | Central pivot and restrained accent |

Use the supplied logo files as the source of truth. Do not recolor, redraw, stretch, rotate, add effects to, or rearrange the shield segments. Keep the center pivot visible at small sizes.

## Placement

- Use the horizontal light lockup on light documentation backgrounds.
- Use the horizontal dark lockup on dark backgrounds.
- Use the standalone shield/app icon where space is constrained, including the dashboard header, desktop application, favicon and touch icon.
- Use monochrome marks for single-color print or contexts where color is unavailable.
- Do not place the dark lockup on a light background or the light lockup on a dark background.
- Preserve comfortable clear space around the mark. As a practical minimum, leave at least the width of the central pivot on every side.
- Never use the social-preview artwork as an in-product logo or app icon.

## Product wording

Use **AgentGuard** with this exact capitalization. Describe the product as an open-source execution-safety layer for AI-agent developers. The optional descriptor `CYBERSECURITY INFRASTRUCTURE` belongs to the supplied brand lockup only; it is not a substitute for the product description or a claim that AgentGuard controls activity outside its configured enforcement path.

## Implementation locations

- Dashboard/browser assets: `dashboard/public/brand/`.
- Desktop bundle icons: `dashboard/src-tauri/icons/`.
- Documentation masters and reference assets: `docs/brand/assets/`.

The original supplied logo pack is retained separately from the application repository. GitHub/social preview artwork is intentionally not wired into the product or modified as part of this branding pass.
