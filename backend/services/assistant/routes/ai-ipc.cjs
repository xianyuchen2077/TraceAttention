'use strict';
const GetAISettingsMessage = require('../api/GetAISettingsMessage.cjs');
const SaveAISettingsMessage = require('../api/SaveAISettingsMessage.cjs');
const CancelAIMessage = require('../api/CancelAIMessage.cjs');
const RequestAIMessage = require('../api/RequestAIMessage.cjs');

function bindAIIPC({ ipcMain, ownsPanel, settings, service, engine, networkEnabled = true }) {
  for (const Message of [GetAISettingsMessage, SaveAISettingsMessage, CancelAIMessage, RequestAIMessage]) {
    ipcMain.handle(Message.channel, (event, input) => {
      if (!ownsPanel(event)) {
        return { ok: false, code: 'SENDER_REJECTED', error: '只有学习面板可以使用 AI 辅助。' };
      }
      return new Message(input).plan({ settings, service, engine, networkEnabled });
    });
  }
}
module.exports = { bindAIIPC };
