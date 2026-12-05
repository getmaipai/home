# H-demo2: image Studio demo and narrow target popover

In the pinned `commons-tags` kit copy:

1. In the schema `image_editor` node integration, allow Home to provide its dev-only `edit-result` fixture handler (including the local preview and Keep/Try again/Undo actions) to the Image Studio `image_editor` node. The Image Studio's `Comment` tool and `comment_examples` must remain visible and usable when the route is `/apps/image/studio?demo=edit-result`, even when image engine status is Paused. Keep normal engine gating and real edit calls unchanged when the dev-only query is absent or the frontend is not in dev mode.
2. At 390px viewport width, reposition the target-mode popover so it does not cover the example chips. Keep the trigger, options and chips reachable by keyboard and touch.

Home-side investigation: `/apps/image/studio` is a package schema page (`backend/packages/image/pages/studio.json`) rendered through the kit's `image_editor` node; Home's existing `useImageEditor` demo fixture only backs the Chat editor. The target-mode popover is owned by the kit. No commons files were changed in this worktree.
