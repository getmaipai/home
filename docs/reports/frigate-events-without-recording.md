# Frigate events with recording off

Verdict: yes, events reach Home Assistant with recordings and snapshots off.

One camera, 6 minutes: Frigate listed 0 stored events (it stores none when clips and snapshots are both off; its MQTT messages still go out) and Home Assistant saw the sensor turn on 11 times. Frigate version 0.18-0.

How this was run: Frigate, Home Assistant and a Mosquitto broker in throwaway containers on one development machine, with a looped public
test video (UR Fall Detection, people walking in a room) as the camera. Recording and snapshots were off in Frigate's configuration, and no
file appeared under its recordings or clips folders. In a separate 90-second window the broker carried 59 `frigate/events` messages for a
person, each marked as having no clip and no snapshot. Not covered: a real camera.
