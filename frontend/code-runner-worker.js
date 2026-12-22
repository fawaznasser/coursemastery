// Runs a student's Python inside a Web Worker, away from the page. The page
// stops the worker if the code never finishes (see code-runner.js).
import { loadPyodide } from "./vendor/pyodide-314.0.8/pyodide.mjs";

const HARNESS = String.raw`
import ast, builtins, io, json, math, sys

class _StepLimit(BaseException):
    pass

class _Out(io.StringIO):
    def write(self, s):
        if self.tell() < 20000:
            super().write(s)
        return len(s)

def _facts(tree):
    kinds, calls, defines, recursive, unused = set(), [], [], [], []
    nested = False
    shapes = {"set", "dict", "list", "slice", "comprehension"}
    names = {ast.For: "for", ast.AsyncFor: "for", ast.While: "while", ast.If: "if", ast.IfExp: "if",
             ast.Return: "return", ast.Try: "try", ast.Lambda: "lambda", ast.Break: "break",
             ast.Continue: "continue", ast.ClassDef: "class", ast.With: "with", ast.Yield: "yield",
             ast.Raise: "raise", ast.Slice: "slice", ast.Dict: "dict", ast.Set: "set", ast.List: "list",
             ast.ListComp: "comprehension", ast.SetComp: "comprehension", ast.DictComp: "comprehension",
             ast.GeneratorExp: "comprehension", ast.In: "in", ast.NotIn: "in", ast.Tuple: "tuple",
             ast.And: "and", ast.Or: "or", ast.Not: "not", ast.Assert: "assert", ast.Is: "is", ast.IsNot: "is", ast.Pass: "pass"}
    def called(node):
        f = node.func
        return f.id if isinstance(f, ast.Name) else f.attr if isinstance(f, ast.Attribute) else None
    def walk(node, in_loop):
        nonlocal nested
        loop = isinstance(node, (ast.For, ast.AsyncFor, ast.While))
        if loop and in_loop:
            nested = True
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            in_loop = False
        for child in ast.iter_child_nodes(node):
            walk(child, in_loop or loop)
    walk(tree, False)
    for node in ast.walk(tree):
        for cls, name in names.items():
            if isinstance(node, cls):
                kinds.add(name)
        if isinstance(node, ast.If) and node.orelse:
            kinds.add("else")
            if len(node.orelse) == 1 and isinstance(node.orelse[0], ast.If):
                kinds.add("elif")
        if isinstance(node, ast.DictComp): kinds.add("dict")
        if isinstance(node, ast.Constant) and node.value in (None, True, False) and isinstance(node.value, (bool, type(None))): kinds.add(str(node.value))
        if isinstance(node, ast.SetComp): kinds.add("set")
        if isinstance(node, ast.ListComp): kinds.add("list")
        if isinstance(node, ast.Name) and node.id not in shapes: kinds.add(node.id)
        if isinstance(node, ast.Attribute) and node.attr not in shapes: kinds.add(node.attr)
        if isinstance(node, ast.arg) and node.arg not in shapes: kinds.add(node.arg)
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            kinds.add("import")
            for a in node.names: kinds.add(a.name)
            if isinstance(node, ast.ImportFrom) and node.module: kinds.add(node.module)
        if isinstance(node, ast.Call):
            n = called(node)
            if n:
                calls.append(n)
                if n in ("dict", "defaultdict", "Counter"): kinds.add("dict")
                if n in ("set", "frozenset"): kinds.add("set")
                if n == "list": kinds.add("list")
        if isinstance(node, ast.ClassDef): defines.append(node.name)
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            defines.append(node.name)
            inside = [n for part in node.body for n in ast.walk(part)]
            if any(isinstance(n, ast.Call) and (
                    (isinstance(n.func, ast.Name) and n.func.id == node.name) or
                    (isinstance(n.func, ast.Attribute) and n.func.attr == node.name)) for n in inside):
                recursive.append(node.name)
            used = {n.id for n in inside if isinstance(n, ast.Name)}
            params = [a.arg for a in node.args.posonlyargs + node.args.args + node.args.kwonlyargs if a.arg not in ("self", "cls")]
            lost = [p for p in params if p not in used and not p.startswith("_")]
            real = [s for s in node.body if not isinstance(s, ast.Pass) and not (isinstance(s, ast.Expr) and isinstance(s.value, ast.Constant))]
            if lost and real: unused.append({"name": node.name, "params": lost})
    return {"kinds": sorted(kinds), "calls": calls, "defines": defines, "recursive": recursive, "nested": nested, "unusedParams": unused}

def _same(want, got):
    if isinstance(want, bool) or isinstance(got, bool):
        return type(want) == type(got) and want == got
    if isinstance(want, (int, float, complex)) and isinstance(got, (int, float, complex)):
        try:
            return want == got or math.isclose(want, got, rel_tol=1e-6, abs_tol=1e-9)
        except (TypeError, OverflowError):
            return False
    if isinstance(want, (list, tuple)):
        return type(want) == type(got) and len(want) == len(got) and all(_same(a, b) for a, b in zip(want, got))
    if isinstance(want, dict):
        return isinstance(got, dict) and want.keys() == got.keys() and all(_same(want[k], got[k]) for k in want)
    return want == got

def _short(value, limit=300):
    try:
        text = value if isinstance(value, str) else repr(value)
    except BaseException:
        text = "(a value that cannot be shown)"
    return text if len(text) <= limit else text[:limit - 3] + "..."

def _tidy(text):
    return "\n".join(line.rstrip() for line in text.replace("\r\n", "\n").strip("\n").split("\n")).rstrip()

def _error(err):
    line, tb = None, err.__traceback__
    while tb:
        if tb.tb_frame.f_code.co_filename == "<answer>": line = tb.tb_lineno
        tb = tb.tb_next
    where = f" on line {line}" if line else ""
    if isinstance(err, RecursionError):
        return f"RecursionError{where}: the function kept calling itself. Check the base case."
    if isinstance(err, EOFError):
        return f"The code asked for more input than the test gives{where}."
    return f"{type(err).__name__}{where}: {_short(str(err), 200)}"

def _check(code_text):
    try:
        tree = ast.parse(code_text, "<answer>")
        compile(tree, "<answer>", "exec")
        return json.dumps({"facts": _facts(tree)})
    except SyntaxError as err:
        return json.dumps({"syntaxError": {"line": err.lineno, "message": err.msg}})
    except (RecursionError, ValueError, MemoryError) as err:
        return json.dumps({"syntaxError": {"line": None, "message": str(err)}})

def _test(code_text, test_json):
    test = json.loads(test_json)
    call = (test.get("call") or "").strip()
    limit = int(test.get("maxSteps") or 0)
    out, saved = _Out(), (sys.stdin, sys.stdout, sys.stderr, builtins.input)
    sys.stdin = io.StringIO(test.get("stdin") or "")
    sys.stdout = sys.stderr = out
    def ask(prompt=""):
        line = sys.stdin.readline()
        if not line: raise EOFError("no more input")
        return line.rstrip("\n")
    builtins.input = ask
    steps = 0
    def trace(frame, event, arg):
        nonlocal steps
        if frame.f_code.co_filename != "<answer>": return None
        if event == "line":
            steps += 1
            if steps > limit: raise _StepLimit()
        return trace
    try:
        ns = {"__name__": "solution" if call else "__main__"}
        program = compile(code_text, "<answer>", "exec")
        if test.get("probe"):
            # A free run from the exam page: show what it prints and gives back.
            ns["__name__"] = "__main__"
            try:
                exec(program, ns)
                reply = {"status": "ran"}
                if call:
                    lines = ast.parse(call, "<test>")
                    last = lines.body.pop() if lines.body and isinstance(lines.body[-1], ast.Expr) else None
                    exec(compile(lines, "<test>", "exec"), ns)
                    if last:
                        value = eval(compile(ast.Expression(last.value), "<test>", "eval"), ns)
                        if value is not None: reply["value"] = _short(repr(value), 3000)
                return json.dumps({**reply, "out": out.getvalue().rstrip()})
            except SystemExit:
                return json.dumps({"status": "ran", "out": out.getvalue().rstrip()})
            except Exception as err:
                return json.dumps({"status": "ran", "out": out.getvalue().rstrip(), "error": _error(err)})
        if not call:
            if limit: sys.settrace(trace)
            try: exec(program, ns)
            except SystemExit: pass
            finally: sys.settrace(None)
            want, got = _tidy(test.get("expected") or ""), _tidy(out.getvalue())
            if want == got: return json.dumps({"status": "pass"})
            loose = lambda s: "".join(s.split()).lower()
            if loose(want) == loose(got):
                return json.dumps({"status": "format", "got": _short(got), "message": "Right answer, but the spacing or capital letters differ from what was asked."})
            return json.dumps({"status": "fail", "got": _short(got) or "(nothing printed)", "message": "Wrong output."})
        exec(program, ns)
        before = out.getvalue()
        lines = ast.parse(call, "<test>")
        if not isinstance(lines.body[-1], ast.Expr): raise ValueError("the last line of the test must be an expression")
        setup = ast.Module(lines.body[:-1], [])
        last = ast.Expression(lines.body[-1].value)
        # The expected value is worked out separately so the answer can't change it.
        want = eval(test.get("expected") or "None", {})
        if limit: sys.settrace(trace)
        try:
            exec(compile(setup, "<test>", "exec"), ns)
            got = eval(compile(last, "<test>", "eval"), ns)
        finally:
            sys.settrace(None)
        if _same(want, got): return json.dumps({"status": "pass"})
        printed = out.getvalue()[len(before):].strip()
        if got is None and want is not None and printed:
            return json.dumps({"status": "fail", "got": "None", "printed": True, "message": f"Returned nothing, but printed {_short(printed, 80)}."})
        message = "Wrong result."
        if type(want) != type(got) and got is not None:
            message = f"Gave a {type(got).__name__}, expected a {type(want).__name__}."
        elif got is None:
            message = "Returned nothing. Is a return missing?"
        return json.dumps({"status": "fail", "got": _short(got), "message": message})
    except _StepLimit:
        return json.dumps({"status": "steps", "message": f"Stopped after {limit} steps: this method is too slow for a large input."})
    except KeyboardInterrupt:
        raise
    except BaseException as err:
        return json.dumps({"status": "error", "message": _error(err)})
    finally:
        sys.settrace(None)
        sys.stdin, sys.stdout, sys.stderr, builtins.input = saved
`;

// Use the copy of Python that code-runner.js stored, when there is one.
const networkFetch = self.fetch.bind(self);
self.fetch = async (input, init) => {
    try {
        const stored = await caches.match(typeof input === "string" ? new URL(input, import.meta.url).href : input.href || input.url);
        if (stored) return stored;
    } catch { /* no storage: use the network */ }
    return networkFetch(input, init);
};

let check;
let runTest;

try {
    const py = await loadPyodide({ indexURL: new URL("./vendor/pyodide-314.0.8/", import.meta.url).href });
    // Answers are plain Python: no reaching out to the browser or the network.
    py.runPython("import sys\nfor _m in ('js', 'pyodide_js'): sys.modules[_m] = None");
    const scope = py.globals.get("dict")();
    py.runPython(HARNESS, { globals: scope });
    check = scope.get("_check");
    runTest = scope.get("_test");
    postMessage({ type: "ready" });
} catch (err) {
    postMessage({ type: "failed", message: String(err?.message || err) });
}

onmessage = ({ data }) => {
    try {
        const reply = data.type === "check"
            ? check(data.code)
            : runTest(data.code, JSON.stringify(data.test));
        postMessage({ type: "result", id: data.id, value: JSON.parse(reply) });
    } catch (err) {
        postMessage({ type: "result", id: data.id, value: { status: "error", message: String(err?.message || err).trim().split("\n").pop() } });
    }
};
