export type * from "./model.ts";
export {
  scan,
  createTokenScanner,
  type TokenScanner,
  type SlashGoal,
} from "./lexer.ts";
export {
  parseModule,
  parseStrictScript,
  parseScript,
  parseEvalScript,
  type EvalScriptContext,
} from "./parser.ts";
export {
  syntaxHash,
  visitModule,
  rewriteModule,
  type SyntaxVisitor,
  type SyntaxRewrite,
} from "./rewrite.ts";
export { syntaxKey, syntaxKeyHash, syntaxKeyMatches } from "./key.ts";
export { literalPropertyName } from "./literals.ts";

export { isOptionalChain, isDirectEvalCandidate } from "./chains.ts";
export {
  bindingIdentifiers,
  visitBindingExpressions,
  parameterIdentifiers,
  visitParameterExpressions,
  parameterHasExpressions,
  isSimpleParameter,
  expectedArgumentCount,
  typeParameterCount,
} from "./bindings.ts";
export {
  parseDynamicFunction,
  type DynamicFunctionKind,
  type DynamicFunctionSyntax,
} from "./dynamic-functions.ts";
export {
  eraseTypeSyntax,
  typeOnlyDeclarations,
  type TypeErasureOptions,
} from "./erase-types.ts";
export {
  createSyntaxWriter,
  finishSyntaxWriter,
  createSyntaxReader,
  writeByte,
  writeBool,
  writeOptBool,
  writeUint,
  writeOptUint,
  writeFloat64,
  writeStr,
  writeOptStr,
  writeModuleTo,
  readByte,
  readBool,
  readOptBool,
  readUint,
  readOptUint,
  readFloat64,
  readStr,
  readOptStr,
  readModuleFrom,
  encodeModule,
  decodeModule,
  type SyntaxBinaryWriter,
  type SyntaxBinaryReader,
} from "./codec.ts";
