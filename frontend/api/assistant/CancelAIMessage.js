class CancelAIMessage {
  constructor(input) {
    this.input = input;
  }

  send(bridge) {
    return bridge.cancelAI(this.input);
  }
}
