# Page JSON section heading style

In the pinned `@maipai/ui` copy, `src/primitives/Section.tsx` renders a page JSON `section` node through `NodeRenderer`'s `SectionNodeView`. With the default variant, its heading is `border-l-2 border-primary pl-2 text-lg font-bold text-foreground`; this makes Browse and Library headings larger and visually distinct from Home's All apps section title.

Change the default section heading to the same title treatment as `PageHeading`: `text-section font-semibold`, with no accent border or compensating padding. Use the same vertical title-to-content spacing as the All apps section title (`gap-1` for the heading stack). Keep the Element's own section/card layout props and variants intact. Apply this to the page JSON section renderer so Browse and Library use a consistent shared section-heading style.
