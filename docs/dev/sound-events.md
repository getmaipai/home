# Sound events in Home

Home listens to the frames already sent to the voice socket by robot, pod, and hub devices. It does not open another microphone path. With listening enabled, it sends a rolling two second PCM window to the Stack once per second and drops the audio after classification.

The rules:

1. Listening starts off for every device.
2. An admin selects `continual` for a robot or hub device.
3. The household ambient switch must also be on.
4. Only adult sessions can be sampled. Child, teen, and guest sessions are skipped.
5. Speech has priority, so windows are skipped while VAD says someone is speaking.
6. Only one classification runs per device; busy windows are dropped.
7. At most eight devices classify at once. A missing Stack model pauses retries for one minute.
8. Audio and labels are not logged or stored. Browser listening, the indicator, and `/me/scene` are not built yet.

To enable it in the dev hub, open Settings, then Devices, choose a robot or hub device, and set “Listen for household sounds” to `continual`. Leave the household switch on. The setting is off by default.

Sampler tests pass fake PCM frames and a fake classifier to `createHearSampler` or `attachHearSampler`. The tests do not call the Stack or need a microphone.
