import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import project_index as I
class IndexTest(unittest.TestCase):
    def test_incremental_relationships_and_privacy(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)/"IndexDemo";root.mkdir()
            subprocess.run(["git","init","-q",str(root)],check=True)
            for rel,body in {"a.py":"import b\n","b.py":"x=1\n","app.ts":"import {x} from './module';\n","module.ts":"export const x=1;\n",".env":"private","credentials.json":"private",".gitignore":"ignored.py\n","ignored.py":"private","node_modules/a.js":"private"}.items():
                path=root/rel;path.parent.mkdir(parents=True,exist_ok=True);path.write_text(body)
            (root/"link.py").symlink_to(Path(tmp)/"outside.py")
            (Path(tmp)/"outside.py").write_text("import b")
            graph,cache,parsed=I.build(root)
            paths=[n["path"] for n in graph["nodes"]]
            self.assertEqual(set(paths),{"IndexDemo/a.py","IndexDemo/b.py","IndexDemo/app.ts","IndexDemo/module.ts"})
            self.assertEqual({(paths[a],paths[b]) for a,b,_ in graph["edges"]},{("IndexDemo/a.py","IndexDemo/b.py"),("IndexDemo/app.ts","IndexDemo/module.ts")})
            self.assertEqual(parsed,4)
            again,cache,parsed=I.build(root,cache)
            self.assertEqual(parsed,0);self.assertEqual(again["hash"],graph["hash"])
            (root/"a.py").write_text("x=2\n")
            changed,cache,parsed=I.build(root,cache)
            self.assertEqual(parsed,1);self.assertEqual(len(changed["edges"]),1)
            (root/"module.ts").unlink()
            changed,cache,parsed=I.build(root,cache)
            self.assertEqual(parsed,0);self.assertEqual(changed["edges"],[])
            self.assertNotIn("IndexDemo/module.ts",[n["path"] for n in changed["nodes"]])
