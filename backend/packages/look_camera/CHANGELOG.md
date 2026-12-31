# Changelog

## 0.2.0

- `area` looks through every camera in a room or area at once (at most eight) and names any that did not answer. Cameras can come from Home Assistant or Frigate.
- On a robot an admin gave cameras to, only those cameras can be looked through, and a person is never named or described.
- `alert` sets up an adult's own notice for a car arriving or a person being somewhere, lists theirs, or stops one. It never repeats for the same car or person.

## 0.1.0

- First release: `look_camera` takes one picture from an added Home Assistant camera and says what is in it, or says there is no picture.
- Offered conditionally on gate `lookCameraAllowed`, bench row `look-camera`.