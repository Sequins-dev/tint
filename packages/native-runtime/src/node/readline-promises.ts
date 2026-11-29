import {
  InterfaceCore,
  type InterfaceOptions,
  type QuestionOptions,
} from "./readline-core.ts";

export class Interface extends InterfaceCore {
  question(query: string, options?: QuestionOptions): Promise<string> {
    return new Promise<string>((resolve, reject) =>
      this.ask(query, options, resolve, reject),
    );
  }
}

export function createInterface(options: InterfaceOptions): Interface {
  return new Interface(options);
}

export default { Interface, createInterface };
