class SaveAISettingsMessage {
  constructor(input) {
    this.input = input;
  }

  send(bridge) {
    return bridge.saveAISettings(this.input);
  }
}
