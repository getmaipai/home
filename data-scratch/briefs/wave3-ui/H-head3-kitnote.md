# H-head3 kit note

Change the pinned upstream file `ui/src/settings/SettingsShell.tsx` in `getmaipai/commons`: replace the page title class `text-[length:var(--settings-page-title-size)] leading-9 font-semibold` with the shared section type class `text-section font-semibold` so Settings Overview uses the Home section heading scale.

Change the pinned upstream file `ui/src/settings/SettingsRenderer.tsx` in `getmaipai/commons`: replace `text-[length:var(--settings-section-heading-size)] font-medium` on the dynamic section `<Heading>` with `text-section font-semibold` so headings such as “Yours” and “Needs attention” match All apps.
