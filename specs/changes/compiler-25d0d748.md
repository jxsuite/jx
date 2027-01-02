---
spec: compiler.md
level: major
---

§8.1: a component's reactive host style is read through a custom property each instance sets, and the instance's own style now wins where the two collide; §8.1: this includes a reactive custom property the author named on the host, so an instance's own value of it wins after hydration too; §4.3: a reactive style binds that property.
