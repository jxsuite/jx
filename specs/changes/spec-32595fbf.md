---
spec: spec.md
level: major
---

§23.2: a document carries its own modules as module scripts, script type="module" children of its root element (timing: "server" for the server module) in place of $script, named by $src "#client", "#server" or "#<id>"; a module script is consumed and never emitted, every other script is a literal element, and a script that runs never holds a template. §22.1: script is always an element in .jxn, timing= on a script is the member, and $element "script" is gone. §3.1 and §17 no longer reserve $script; §18 cites HTML for §23.2.
