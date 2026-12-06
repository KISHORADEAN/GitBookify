import re
import unittest
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[1]


class WorkflowTests(unittest.TestCase):
    def test_ci_checks_python_and_browser_code_on_main_and_pull_requests(self):
        workflow = yaml.load(
            (ROOT / '.github' / 'workflows' / 'ci.yml').read_text(encoding='utf-8'),
            Loader=yaml.BaseLoader,
        )
        self.assertIn('main', workflow['on']['push']['branches'])
        self.assertIn('main', workflow['on']['pull_request']['branches'])
        self.assertEqual(workflow['permissions']['contents'], 'read')
        steps = workflow['jobs']['test']['steps']
        commands = '\n'.join(step.get('run', '') for step in steps)
        self.assertIn('npm test', commands)
        self.assertIn('python -m unittest discover -s tests', commands)

    def test_workflows_pin_actions_to_full_commit_shas(self):
        for filename in ('ci.yml', 'pages.yml'):
            workflow = yaml.load(
                (ROOT / '.github' / 'workflows' / filename).read_text(encoding='utf-8'),
                Loader=yaml.BaseLoader,
            )
            for job in workflow['jobs'].values():
                for step in job['steps']:
                    if 'uses' in step:
                        self.assertRegex(step['uses'], r'^[^@]+@[0-9a-f]{40}(?:\\s+# v\\S+)?$', filename)

    def test_pages_workflow_uploads_only_site_build_and_guards_deployment(self):
        workflow = yaml.load(
            (ROOT / '.github' / 'workflows' / 'pages.yml').read_text(encoding='utf-8'),
            Loader=yaml.BaseLoader,
        )
        self.assertIn('main', workflow['on']['push']['branches'])
        self.assertIn('workflow_dispatch', workflow['on'])
        self.assertEqual(workflow['permissions']['contents'], 'read')
        self.assertNotIn('pages', workflow['permissions'])
        self.assertNotIn('id-token', workflow['permissions'])
        build = workflow['jobs']['build']
        self.assertEqual(build['permissions']['contents'], 'read')
        build_commands = '\n'.join(step.get('run', '') for step in build['steps'])
        self.assertIn('npm test', build_commands)
        self.assertIn('python -m unittest discover -s tests', build_commands)
        self.assertIn('python scripts/build_pages.py', build_commands)
        upload = next(step for step in build['steps'] if 'upload-pages-artifact' in step.get('uses', ''))
        self.assertEqual(upload['with']['path'], 'site-build')
        self.assertEqual(upload['with']['include-hidden-files'], 'true')

        deploy = workflow['jobs']['deploy']
        self.assertEqual(deploy['needs'], 'build')
        self.assertEqual(deploy['if'], "github.ref == 'refs/heads/main'")
        self.assertEqual(deploy['permissions']['pages'], 'write')
        self.assertEqual(deploy['permissions']['id-token'], 'write')
        self.assertNotIn('contents', deploy['permissions'])
        self.assertTrue(any('deploy-pages' in step.get('uses', '') for step in deploy['steps']))


if __name__ == '__main__':
    unittest.main()
