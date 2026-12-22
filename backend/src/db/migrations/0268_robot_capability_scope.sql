UPDATE devices
SET capabilities = json_insert(json_insert(json_insert(json_insert(capabilities,
  '$[#]', 'mic'), '$[#]', 'speaker'), '$[#]', 'screen'), '$[#]', 'camera')
WHERE kind = 'robot' AND json_valid(capabilities)
  AND EXISTS (SELECT 1 FROM json_each(devices.capabilities) WHERE value = 'no_vendor_login')
  AND NOT EXISTS (SELECT 1 FROM json_each(devices.capabilities) WHERE value = 'camera');
