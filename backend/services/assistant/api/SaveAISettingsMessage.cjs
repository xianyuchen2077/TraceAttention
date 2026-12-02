'use strict';
class SaveAISettingsMessage {
  static channel = 'study:ai-save-settings';

  constructor(input) {
    this.input = input;
  }

  async plan({ service, settings, networkEnabled }) {
    service.cancel();
    try {
      const saved = await settings.save(this.input);
      return { ok: true, settings: { ...saved, simulationOnly: !networkEnabled } };
    } catch {
      return { ok: false, code: 'AI_SETTINGS', error: '设置未能保存。请检查密钥格式；加密不可用时可取消本机保存。', settings: { ...settings.publicState(), simulationOnly: !networkEnabled } };
    }
  }
}
module.exports = SaveAISettingsMessage;
