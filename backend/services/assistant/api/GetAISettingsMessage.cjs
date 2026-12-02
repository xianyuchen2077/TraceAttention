'use strict';
class GetAISettingsMessage {
  static channel = 'study:ai-settings';

  plan({ settings, networkEnabled }) {
    return { ok: true, settings: { ...settings.publicState(), simulationOnly: !networkEnabled } };
  }
}
module.exports = GetAISettingsMessage;
