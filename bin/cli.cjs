#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const {parseArgs} = require('node:util');
const {extname} = require('node:path');
const {parseCSV, reviewBatch, toCSV, exampleRows} = require('../review.js');
const {serve, MAX_BYTES} = require('./mcp.cjs');

const HELP = `Sourcing Review · local batch review · 本地选品复核

  sourcing-review review <file|-> [--input-format json|csv] [--format json|csv] [--output new-file]
  sourcing-review example
  sourcing-review schema
  sourcing-review mcp
  sourcing-review --help | --version

Use "node bin/cli.cjs" in place of "sourcing-review" from a checkout.
UTF-8 input: a JSON row, array, {"rows":[...]}, or CSV with named columns.
Use - for stdin. Output defaults to JSON on stdout. Files must not exist.
最多 1000 行，输入上限 8 MiB。所有业务判定的退出码均为 0。
Errors on stderr: 1 internal, 2 usage, 3 input, 4 I/O.
`;

class CliError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function options(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true,
      options: {
        format: {type:'string'}, 'input-format': {type:'string'},
        output: {type:'string', short:'o'},
        help: {type:'boolean', short:'h'}, version: {type:'boolean', short:'v'}
      }
    });
  } catch (error) {
    throw new CliError(2, error.message);
  }
  const {positionals, values} = parsed;
  if (values.help || !argv.length) return {command:'help'};
  if (values.version) return {command:'version'};
  const [command, file] = positionals;
  if (command !== 'review') {
    if (!['example','schema','mcp','help'].includes(command) ||
        positionals.length !== 1 || Object.keys(values).length) {
      throw new CliError(2, 'Use --help for valid commands');
    }
    return {command};
  }
  if (!file || positionals.length !== 2 || values.output === '') {
    throw new CliError(2, 'Usage: review <file|-> [--output new-file]');
  }
  for (const name of ['format', 'input-format']) {
    if (values[name] !== undefined && !['json','csv'].includes(values[name])) {
      throw new CliError(2, '--' + name + ' must be json or csv');
    }
  }
  return {command, file, format: values.format || 'json', inputFormat: values['input-format'], output: values.output};
}

// Limit bytes before decoding to protect both regular files and piped input.
async function readInput(file) {
  const input = file === '-' ? process.stdin : fs.createReadStream(file);
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of input) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new CliError(3, 'Input exceeds 8 MiB');
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(4, 'Cannot read input (' + error.code + ')');
  }
  try {
    return new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks));
  } catch {
    throw new CliError(3, 'Input must be UTF-8');
  }
}

function parseInput(text, file, format) {
  if (!text.trim()) throw new Error('Input is empty');
  const suffix = extname(file).toLowerCase();
  if (!format) {
    if (suffix === '.json') format = 'json';
    else if (suffix === '.csv') format = 'csv';
    else format = /^\s*[\[{]/.test(text) ? 'json' : 'csv';
  }
  if (format === 'csv') return parseCSV(text);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON');
  }
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') throw new Error('Expected a JSON row, array, or {rows:[...]}');
  if (!Object.hasOwn(data, 'rows')) return [data];
  if (!Array.isArray(data.rows) || Object.keys(data).length !== 1) {
    throw new Error('The batch envelope must contain only a rows array');
  }
  return data.rows;
}

async function main() {
  const {command, file, format, inputFormat, output} = options(process.argv.slice(2));
  if (command === 'mcp') return serve(process.stdin, process.stdout);
  if (command === 'help') return process.stdout.write(HELP);
  if (command === 'version') return console.log(require('../package.json').version);
  if (command === 'schema') return console.log(JSON.stringify(require('../schema.json'), null, 2));
  if (command === 'example') return console.log(JSON.stringify({rows:exampleRows}, null, 2));

  const text = await readInput(file);
  let report;
  try {
    report = reviewBatch(parseInput(text, file, inputFormat));
  } catch (error) {
    throw new CliError(3, error.message);
  }
  const result = format === 'csv' ? toCSV(report) : JSON.stringify(report) + '\n';
  if (!output || output === '-') return process.stdout.write(result);
  try {
    await fs.promises.writeFile(output, result, {encoding:'utf8', flag:'wx'});
  } catch (error) {
    throw new CliError(4, error.code === 'EEXIST' ? 'Refusing to overwrite an existing file' :
      'Cannot write output (' + error.code + ')');
  }
}

function fail(code, message) {
  process.exitCode = code;
  process.stderr.write(JSON.stringify({error:{code, message}}) + '\n');
}
process.stdout.on('error', () => fail(4, 'Cannot write stdout'));
main().catch(error => {
  if (error instanceof CliError) fail(error.code, error.message);
  else fail(1, 'Internal error');
});
