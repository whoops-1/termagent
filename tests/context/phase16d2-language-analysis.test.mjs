import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { analyzeSource, languageFor } from '../../dist/context/symbols.js'
import { buildRepositoryMap, invalidateRepositoryCache } from '../../dist/context/repository.js'

async function temp(prefix) { return mkdtemp(path.join(tmpdir(), prefix)) }
async function cleanup(root) {
  await invalidateRepositoryCache(root).catch(() => {})
  await rm(root, { recursive: true, force: true })
}
async function write(root, file, content) {
  const target = path.join(root, file)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, content)
}

 test('16D.2: language routing covers the upstream structural languages and common mobile targets', () => {
  const cases = [
    ['main.ts', 'typescript'], ['main.js', 'javascript'], ['main.py', 'python'],
    ['main.go', 'go'], ['main.rs', 'rust'], ['Main.java', 'java'],
    ['main.c', 'c'], ['main.cpp', 'cpp'], ['main.h', 'cpp'],
    ['Main.cs', 'csharp'], ['Main.kt', 'kotlin'], ['Main.kts', 'kotlin'],
    ['index.php', 'php'], ['main.rb', 'ruby'], ['main.swift', 'swift'], ['View.vue', 'javascript'], ['App.svelte', 'javascript'],
  ]
  for (const [file, expected] of cases) assert.equal(languageFor(file), expected, file)
})

test('16D.2: Go analysis extracts package types, receiver methods, functions and import references', () => {
  const analysis = analyzeSource('server.go', [
    'package api',
    'import (',
    '  "fmt"',
    '  auth "example.com/app/internal/auth"',
    ')',
    'type Server struct { Name string }',
    'func (s *Server) Start() { auth.VerifyToken(); fmt.Println(s.Name) }',
    'func Run() { Start() }',
  ].join('\n'))
  assert.equal(analysis.language, 'go')
  assert.ok(analysis.symbols.some(symbol => symbol.name === 'Server' && symbol.kind === 'class'))
  assert.ok(analysis.symbols.some(symbol => symbol.name === 'Start' && symbol.kind === 'method'))
  assert.ok(analysis.symbols.some(symbol => symbol.name === 'Run' && symbol.kind === 'function'))
  assert.ok(analysis.imports.some(item => item.name === 'auth' && item.source === 'example.com/app/internal/auth'))
  assert.ok(analysis.references.some(item => item.name === 'auth' && item.kind === 'call'))
})

test('16D.2: Go module imports resolve to workspace package files and create dependency edges', async () => {
  const root = await temp('termagent-16d2-go-')
  await write(root, 'go.mod', 'module example.com/termagent\n\ngo 1.22\n')
  await write(root, 'internal/auth/auth.go', 'package auth\nfunc VerifyToken(token string) bool { return token != "" }\n')
  await write(root, 'cmd/server/main.go', [
    'package main',
    'import "example.com/termagent/internal/auth"',
    'func Run() bool { return auth.VerifyToken("token") }',
  ].join('\n'))
  try {
    const map = await buildRepositoryMap(root)
    assert.ok(map.edges.some(edge => edge.from === 'cmd/server/main.go' && edge.to === 'internal/auth/auth.go'))
  } finally { await cleanup(root) }
})

test('16D.2: Rust analysis captures traits, structs, impl methods, uses and calls', () => {
  const analysis = analyzeSource('src/lib.rs', [
    'use crate::auth::{Authenticator, verify_token};',
    'pub struct Server { }',
    'pub trait Store {',
    '  fn save(&self);',
    '}',
    'impl Server {',
    '  pub fn start(&self) { verify_token(); }',
    '}',
  ].join('\n'))
  assert.equal(analysis.language, 'rust')
  assert.ok(analysis.symbols.some(symbol => symbol.name === 'Server' && symbol.kind === 'class'))
  assert.ok(analysis.symbols.some(symbol => symbol.name === 'Store' && symbol.kind === 'interface'))
  assert.ok(analysis.symbols.some(symbol => symbol.name === 'save' && symbol.kind === 'method'))
  assert.ok(analysis.symbols.some(symbol => symbol.name === 'start' && symbol.kind === 'method'))
  assert.ok(analysis.imports.some(item => item.name === 'verify_token' && item.source === 'crate::auth'))
  assert.ok(analysis.references.some(item => item.name === 'verify_token' && item.kind === 'call'))
})

test('16D.2: Rust crate module imports resolve to src module files', async () => {
  const root = await temp('termagent-16d2-rust-')
  await write(root, 'src/auth.rs', 'pub fn verify_token(token: &str) -> bool { !token.is_empty() }\n')
  await write(root, 'src/main.rs', [
    'use crate::auth::verify_token;',
    'pub fn run() -> bool { verify_token("token") }',
  ].join('\n'))
  try {
    const map = await buildRepositoryMap(root)
    assert.ok(map.edges.some(edge => edge.from === 'src/main.rs' && edge.to === 'src/auth.rs'))
  } finally { await cleanup(root) }
})

test('16D.2: Java records, interfaces, constructors, methods and imported types are indexed', async () => {
  const root = await temp('termagent-16d2-java-')
  await write(root, 'src/main/java/app/model/User.java', [
    'package app.model;',
    'public record User(String name) {',
    '  public String display() { return name; }',
    '}',
  ].join('\n'))
  await write(root, 'src/main/java/app/service/UserService.java', [
    'package app.service;',
    'import app.model.User;',
    'public class UserService {',
    '  public UserService() { }',
    '  public User load() { return new User("Ada"); }',
    '}',
  ].join('\n'))
  try {
    const map = await buildRepositoryMap(root)
    const service = map.files.find(file => file.path.endsWith('UserService.java'))
    assert.ok(service.symbols.some(symbol => symbol.name === 'UserService' && symbol.kind === 'class'))
    assert.ok(service.symbols.some(symbol => symbol.name === 'UserService' && symbol.kind === 'method'))
    assert.ok(service.symbols.some(symbol => symbol.name === 'load' && symbol.kind === 'method'))
    assert.ok(map.edges.some(edge => edge.from.endsWith('UserService.java') && edge.to.endsWith('User.java')))
  } finally { await cleanup(root) }
})

test('16D.2: C and C++ capture type definitions, typedefs, prototypes, functions and local includes', async () => {
  const root = await temp('termagent-16d2-cpp-')
  await write(root, 'include/math.hpp', [
    '#pragma once',
    'struct Point { int x; int y; };',
    'using Scalar = double;',
    'class MathOps {',
    'public:',
    '  int add(int a, int b);',
    '};',
    'int calculate(int a, int b);',
  ].join('\n'))
  await write(root, 'src/main.cpp', [
    '#include "../include/math.hpp"',
    'int calculate(int a, int b) { return add(a, b); }',
    'void run() { calculate(1, 2); }',
  ].join('\n'))
  await write(root, 'include/types.h', [
    'typedef struct Node { int value; } Node;',
    'enum State { READY, FAILED };',
    'int node_value(Node *node);',
  ].join('\n'))
  try {
    const map = await buildRepositoryMap(root)
    const header = map.files.find(file => file.path === 'include/math.hpp')
    const types = map.files.find(file => file.path === 'include/types.h')
    assert.ok(header.symbols.some(symbol => symbol.name === 'Point' && symbol.kind === 'class'))
    assert.ok(header.symbols.some(symbol => symbol.name === 'Scalar' && symbol.kind === 'type'))
    assert.ok(header.symbols.some(symbol => symbol.name === 'MathOps' && symbol.kind === 'class'))
    assert.ok(header.symbols.some(symbol => symbol.name === 'add' && symbol.kind === 'method'))
    assert.ok(header.symbols.some(symbol => symbol.name === 'calculate' && symbol.kind === 'function'))
    assert.ok(types.symbols.some(symbol => symbol.name === 'Node' && symbol.kind === 'class'))
    assert.ok(types.symbols.some(symbol => symbol.name === 'State' && symbol.kind === 'enum'))
    assert.ok(types.symbols.some(symbol => symbol.name === 'node_value' && symbol.kind === 'function'))
    assert.ok(map.edges.some(edge => edge.from === 'src/main.cpp' && edge.to === 'include/math.hpp'))
  } finally { await cleanup(root) }
})

test('16D.2: C sharp, Kotlin, PHP, Ruby and Swift receive lexical structural fallback analysis', () => {
  const fixtures = [
    ['Program.cs', 'csharp', 'public class Program {\n public void Run() { }\n}', 'Program', 'Run'],
    ['Main.kt', 'kotlin', 'class Main {\n fun run() { }\n}', 'Main', 'run'],
    ['Controller.php', 'php', '<?php\nclass Controller {\n public function show() { }\n}\nfunction helper() { }', 'Controller', 'show'],
    ['app.rb', 'ruby', 'class App\n def run\n end\nend', 'App', 'run'],
    ['main.swift', 'swift', 'struct User {\n func load() { }\n}\nfunc run() { }', 'User', 'load'],
  ]
  for (const [file, language, source, typeName, functionName] of fixtures) {
    const analysis = analyzeSource(file, source)
    assert.equal(analysis.language, language, file)
    assert.ok(analysis.symbols.some(symbol => symbol.name === typeName), `${file} missing ${typeName}`)
    assert.ok(analysis.symbols.some(symbol => symbol.name === functionName), `${file} missing ${functionName}`)
  }
})

test('16D.2: comments and string literals do not create phantom definitions or references', () => {
  const analysis = analyzeSource('main.cpp', [
    '// int phantomCall() { return 0; }',
    'const char *message = "phantomCall()";',
    'int realCall() { return 1; }',
    'int run() { return realCall(); }',
  ].join('\n'))
  assert.ok(!analysis.symbols.some(symbol => symbol.name === 'phantomCall'))
  assert.ok(analysis.symbols.some(symbol => symbol.name === 'realCall'))
  assert.ok(analysis.references.some(reference => reference.name === 'realCall' && reference.kind === 'call'))
  assert.ok(!analysis.references.some(reference => reference.name === 'phantomCall'))

  const rust = analyzeSource('lib.rs', 'const MESSAGE: &str = r#\"fakeCall(\"#;\nfn realCall() {}\n')
  assert.ok(!rust.references.some(reference => reference.name === 'fakeCall'))
  const cpp = analyzeSource('raw.cpp', 'auto message = R\"tag(fakeCall())tag\";\nint realCall() {}\n')
  assert.ok(!cpp.references.some(reference => reference.name === 'fakeCall'))
})

test('16D.2: the versioned analysis cache persists the expanded language records', async () => {
  const root = await temp('termagent-16d2-cache-')
  await write(root, 'src/main.go', 'package main\nfunc Run() {}\n')
  try {
    const first = await buildRepositoryMap(root)
    const cache = JSON.parse(await readFile(first.cache.path, 'utf8'))
    assert.equal(cache.version, 5)
    assert.equal(cache.files.find(file => file.path === 'src/main.go').analysis.language, 'go')
    const second = await buildRepositoryMap(root)
    assert.equal(second.cache.miss, 0)
    assert.deepEqual(second.files[0].symbols, first.files.find(file => file.path === 'src/main.go').symbols)
  } finally { await cleanup(root) }
})
