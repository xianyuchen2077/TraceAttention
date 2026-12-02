class RequestAIMessage {
  constructor(input) {
    this.input = input;
  }

  send(bridge) {
    return bridge.requestAI(this.input);
  }
}
