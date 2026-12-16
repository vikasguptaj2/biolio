import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function spaces(n) {
  return " ".repeat(n);
}

function formatPropName(nameNode, sf) {
  if (ts.isStringLiteral(nameNode) || ts.isNoSubstitutionTemplateLiteral(nameNode)) {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(nameNode.text)
      ? nameNode.text
      : JSON.stringify(nameNode.text);
  }
  if (ts.isIdentifier(nameNode)) {
    return nameNode.text;
  }
  return nameNode.getText(sf);
}

function formatTypeNode(node, indent, sf) {
  if (ts.isTypeLiteralNode(node)) {
    if (node.members.length === 0) {
      return "{}";
    }
    const inner = node.members
      .map((member) => {
        if (ts.isPropertySignature(member)) {
          const name = formatPropName(member.name, sf);
          const opt = member.questionToken ? "?" : "";
          const typeStr = member.type ? formatTypeNode(member.type, indent + 2, sf) : "unknown";
          return `${spaces(indent + 2)}${name}${opt}: ${typeStr}`;
        }
        if (ts.isIndexSignatureDeclaration(member)) {
          return `${spaces(indent + 2)}${member.getText(sf)}`;
        }
        return `${spaces(indent + 2)}${member.getText(sf)}`;
      })
      .join("\n");
    return `{\n${inner}\n${spaces(indent)}}`;
  }

  if (ts.isMappedTypeNode(node)) {
    const tp = node.typeParameter;
    const constraint = tp.constraint ? formatTypeNode(tp.constraint, indent + 2, sf) : "never";
    const valueType = node.type ? formatTypeNode(node.type, indent + 2, sf) : "never";
    return `{\n${spaces(indent + 2)}[${tp.name.text} in ${constraint}]: ${valueType}\n${spaces(indent)}}`;
  }

  if (ts.isTupleTypeNode(node)) {
    if (node.elements.length === 0) {
      return "[]";
    }
    const hasObjectElements = node.elements.some((el) => ts.isTypeLiteralNode(el));
    if (hasObjectElements) {
      const items = node.elements
        .map((el) => `${spaces(indent + 2)}${formatTypeNode(el, indent + 2, sf)}`)
        .join(",\n");
      return `[\n${items}\n${spaces(indent)}]`;
    }
    return `[${node.elements.map((el) => formatTypeNode(el, indent, sf)).join(", ")}]`;
  }

  if (ts.isArrayTypeNode(node)) {
    return `${formatTypeNode(node.elementType, indent, sf)}[]`;
  }

  if (ts.isUnionTypeNode(node)) {
    return node.types.map((t) => formatTypeNode(t, indent, sf)).join(" | ");
  }

  if (ts.isIntersectionTypeNode(node)) {
    return node.types.map((t) => formatTypeNode(t, indent, sf)).join(" & ");
  }

  if (ts.isParenthesizedTypeNode(node)) {
    return `(${formatTypeNode(node.type, indent, sf)})`;
  }

  if (ts.isIndexedAccessTypeNode(node)) {
    return `${formatTypeNode(node.objectType, indent, sf)}[${formatTypeNode(node.indexType, indent, sf)}]`;
  }

  return node.getText(sf).replace(/\r\n/g, "\n").trim();
}

function formatExprNode(node, indent, sf) {
  if (ts.isAsExpression(node)) {
    return `${formatExprNode(node.expression, indent, sf)} as ${node.type.getText(sf)}`;
  }

  if (ts.isObjectLiteralExpression(node)) {
    if (node.properties.length === 0) {
      return "{}";
    }
    const props = node.properties
      .map((prop) => {
        if (ts.isPropertyAssignment(prop)) {
          const key = formatPropName(prop.name, sf);
          const val = formatExprNode(prop.initializer, indent + 2, sf);
          return `${spaces(indent + 2)}${key}: ${val},`;
        }
        return `${spaces(indent + 2)}${prop.getText(sf)},`;
      })
      .join("\n");
    return `{\n${props}\n${spaces(indent)}}`;
  }

  if (ts.isArrayLiteralExpression(node)) {
    if (node.elements.length === 0) {
      return "[]";
    }
    return `[${node.elements.map((el) => formatExprNode(el, indent, sf)).join(", ")}]`;
  }

  return node.getText(sf).replace(/\r\n/g, "\n").trim();
}

export function formatSupabaseDatabaseTypes(rawSource) {
  const sf = ts.createSourceFile("database.types.ts", rawSource, ts.ScriptTarget.Latest, true);
  const parts = [];

  for (const stmt of sf.statements) {
    if (ts.isTypeAliasDeclaration(stmt) && stmt.name.text === "Database") {
      parts.push(`export type Database = ${formatTypeNode(stmt.type, 0, sf)}`);
      continue;
    }

    if (
      ts.isVariableStatement(stmt) &&
      stmt.declarationList.declarations.length === 1 &&
      ts.isIdentifier(stmt.declarationList.declarations[0].name) &&
      stmt.declarationList.declarations[0].name.text === "Constants" &&
      stmt.declarationList.declarations[0].initializer
    ) {
      const init = stmt.declarationList.declarations[0].initializer;
      parts.push(`export const Constants = ${formatExprNode(init, 0, sf)}`);
      continue;
    }

    parts.push(stmt.getText(sf).replace(/\r\n/g, "\n").trim());
  }

  return `${parts.join("\n\n")}\n`;
}

const THIS_FILE = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(THIS_FILE)) {
  const targetRel = process.argv[2] || "src/types/database.types.ts";
  const targetPath = path.resolve(process.cwd(), targetRel);
  const raw = fs.readFileSync(targetPath, "utf8");
  const formatted = formatSupabaseDatabaseTypes(raw);
  fs.writeFileSync(targetPath, formatted, "utf8");
}
