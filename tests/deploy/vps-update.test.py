import hashlib
import importlib.util
import io
import json
import subprocess
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('deploy', Path(__file__).resolve().parents[2] / 'scripts/deploy/vps-update.py')
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)


class ServiceEnvironmentTests(unittest.TestCase):
    def test_inline_environment_from_repository_unit_and_legacy_units(self):
        unit = Path(__file__).resolve().parents[2] / 'ops/vinahost/11ship-staging.service'
        service = unit.read_text().split('[Service]\n')[1].split('[Install]')[0]
        entries = [line.split('=', 1) for line in service.splitlines() if line and not line.startswith('#')]
        properties = dict(entries)
        properties['EnvironmentFiles'] = properties['EnvironmentFile'] + ' (ignore_errors=no)'
        environment = [value for name, value in entries if name == 'Environment']
        refresh = '/opt/11ship/current/scripts/android-attestation-refresh.mjs /etc/11ship/trust/android-attestation-revocation.json'
        with patch.object(d, 'prop', side_effect=lambda name: properties.get(name, '')), patch.object(d, 'run', return_value=refresh):
            for values in (environment, environment[::-1], [], ['NODE_OPTIONS=--max-old-space-size=384']):
                with self.subTest(values=values):
                    properties['Environment'] = ' '.join(values)
                    d.verify_service()
            for override in ('UNEXPECTED=1', 'NODE_OPTIONS=--max-old-space-size=512', 'M13_ERROR_LOG_PATH=/tmp/events'):
                with self.subTest(override=override), self.assertRaisesRegex(RuntimeError, 'environment overrides'):
                    properties['Environment'] = ' '.join([*environment, override])
                    d.verify_service()


class DeployTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.patch = patch.object(d, 'BASE', self.root)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        (self.root / 'staging.env').write_text('APP_ENV=test\n')
        self.env_patch = patch.object(d, 'ENV', str(self.root / 'staging.env'))
        self.env_patch.start()
        self.addCleanup(self.env_patch.stop)
        (self.root / 'releases').mkdir()
        self.old = self.release('a')
        self.new = self.release('b')
        d.link('current', self.old)
        d.link('previous', self.new)

    def release(self, char):
        release = self.root / 'releases' / (char * 40)
        release.mkdir()
        (release / 'code').write_text('code')
        (release / 'MANIFEST.sha256').write_text(hashlib.sha256(b'code').hexdigest() + '  code\n')
        return release

    def approval_fixture(self):
        name = '1796169600000_example'
        folder = self.new / 'database/migrations'
        folder.mkdir(parents=True)
        (folder / (name + '.sql')).write_text('-- reviewed SQL')
        manifest = self.new / 'ops/selfhosted/reviewed-migrations.json'
        manifest.parent.mkdir(parents=True)
        manifest.write_text(json.dumps({'version': 1, 'migrations': {
            name: {'sha256': d.digest(folder / (name + '.sql')), 'review': 'Adds a new table; old code unchanged.'}
        }}))
        policy = self.root / 'migration-compatibility.json'
        self.root.chmod(0o700)
        owner_patch = patch.object(Path, 'lstat', self.root_owned_stat())
        owner_patch.start()
        self.addCleanup(owner_patch.stop)
        policy_patch = patch.object(d, 'POLICY', policy)
        policy_patch.start()
        self.addCleanup(policy_patch.stop)
        return name, manifest, policy

    def root_owned_stat(self):
        import os
        real = Path.lstat
        def root_stat(path, *args, **kwargs):
            values = list(real(path, *args, **kwargs))
            values[4] = 0
            return os.stat_result(values)
        return root_stat

    def test_reviewed_approval_preserves_policy_is_idempotent_and_only_imports_pending(self):
        name, manifest, policy = self.approval_fixture()
        policy.write_text(json.dumps({'1790000000000_old': 'a' * 64}))
        policy.chmod(0o600)
        d.approve_reviewed(self.new, [name])
        first = policy.read_bytes()
        self.assertEqual(json.loads(first)['1790000000000_old'], 'a' * 64)
        self.assertEqual(json.loads(first)[name], d.reviewed_migrations(self.new)[name])
        self.assertEqual(policy.stat().st_mode & 0o777, 0o600)
        self.assertEqual(len(list(self.root.glob('.migration-compatibility.before-*'))), 1)
        d.approve_reviewed(self.new, [name])
        self.assertEqual(policy.read_bytes(), first)
        self.assertEqual(len(list(self.root.glob('.migration-compatibility.before-*'))), 1)
        policy.unlink()
        d.approve_reviewed(self.new, [])
        self.assertFalse(policy.exists())

    def test_unknown_pending_set_never_partially_approves_or_changes_database(self):
        name, manifest, policy = self.approval_fixture()
        with patch.object(d, 'verify_service'), patch.object(d, 'extract', return_value=self.new), \
             patch.object(d, 'probe', side_effect=['ready', 'ready', json.dumps([name, '1796256000000_unknown'])]), \
             patch.object(d, 'run'), patch.object(d, 'backup') as backup, patch.object(d, 'migrate') as migrate, patch.object(d, 'switch') as switch:
            with self.assertRaisesRegex(RuntimeError, 'needs a compatibility review'):
                d.update('archive', 'b' * 40, True)
            backup.assert_not_called()
            migrate.assert_not_called()
            switch.assert_not_called()
        self.assertFalse(policy.exists())
        self.assertEqual((self.root / 'current').resolve(), self.old)

    def test_modified_sql_or_existing_policy_conflict_is_rejected_without_overwrite(self):
        name, manifest, policy = self.approval_fixture()
        policy.write_text(json.dumps({name: 'a' * 64}))
        policy.chmod(0o600)
        before = policy.read_bytes()
        with self.assertRaisesRegex(RuntimeError, 'policy conflict'):
            d.approve_reviewed(self.new, [name])
        sql = self.new / 'database/migrations' / (name + '.sql')
        sql.write_text('ALTERED SQL')
        with self.assertRaisesRegex(RuntimeError, 'SQL hash mismatch'):
            d.approve_reviewed(self.new, [name])
        self.assertEqual(policy.read_bytes(), before)

    def test_policy_symlink_and_other_writable_policy_or_directory_are_rejected(self):
        name, manifest, policy = self.approval_fixture()
        target = self.root / 'target'
        target.write_text('{}')
        policy.symlink_to(target)
        with self.assertRaisesRegex(RuntimeError, 'symlink'):
            d.approve_reviewed(self.new, [name])
        policy.unlink()
        policy.write_text('{}')
        policy.chmod(0o666)
        with self.assertRaisesRegex(RuntimeError, 'root-owned'):
            d.approve_reviewed(self.new, [name])
        policy.chmod(0o600)
        self.root.chmod(0o777)
        with self.assertRaisesRegex(RuntimeError, 'directory must be root-owned'):
            d.approve_reviewed(self.new, [name])
        self.assertEqual(policy.read_text(), '{}')

    def test_non_root_policy_and_failed_atomic_write_preserve_existing_approvals(self):
        import os
        name, manifest, policy = self.approval_fixture()
        policy.write_text(json.dumps({'1790000000000_old': 'a' * 64}))
        policy.chmod(0o600)
        first = policy.read_bytes()
        real = Path.lstat
        def foreign_owner(path, *args, **kwargs):
            values = list(real(path, *args, **kwargs))
            if path == policy:
                values[4] = 12345
            return os.stat_result(values)
        with patch.object(Path, 'lstat', foreign_owner):
            with self.assertRaisesRegex(RuntimeError, 'root-owned'):
                d.approve_reviewed(self.new, [name])
        with patch.object(d.os, 'replace', side_effect=OSError('simulated disk error')):
            with self.assertRaises(OSError):
                d.approve_reviewed(self.new, [name])
        self.assertEqual(policy.read_bytes(), first)
        self.assertEqual([p.name for p in self.root.glob('.migration-compatibility-*') if not p.name.startswith('.migration-compatibility.before-')], [])

    def test_malformed_duplicate_traversal_or_unreviewed_manifest_is_rejected(self):
        name, manifest, policy = self.approval_fixture()
        for contents in [
            '{"version":1,"version":1,"migrations":{}}',
            json.dumps({'version': 1, 'migrations': {'../escape': {'sha256': 'a' * 64, 'review': 'x'}}}),
            json.dumps({'version': 1, 'migrations': {name: {'sha256': 'a' * 64, 'review': ' '}}}),
            json.dumps({'version': True, 'migrations': {}}),
        ]:
            with self.subTest(contents=contents):
                manifest.write_text(contents)
                with self.assertRaises(RuntimeError):
                    d.approve_reviewed(self.new, [name])
                self.assertFalse(policy.exists())

    def test_approved_update_keeps_backup_before_migrate_and_switch(self):
        name, manifest, policy = self.approval_fixture()
        calls = []
        with patch.object(d, 'verify_service'), patch.object(d, 'extract', return_value=self.new), \
             patch.object(d, 'probe', side_effect=['ready', 'ready', json.dumps([name])]), patch.object(d, 'run'), \
             patch.object(d, 'backup', side_effect=lambda: calls.append('backup')), \
             patch.object(d, 'backup_offsite', side_effect=lambda: calls.append('offsite')), \
             patch.object(d, 'migrate', side_effect=lambda _: calls.append('migrate')), \
             patch.object(d, 'reconcile_runtime_grants', side_effect=lambda _: calls.append('grants')), \
             patch.object(d, 'switch', side_effect=lambda *_: calls.append('switch')):
            d.update('archive', 'b' * 40, True)
        self.assertEqual(calls, ['backup', 'offsite', 'migrate', 'grants', 'switch'])

    def test_runtime_grants_are_atomic_and_checked(self):
        grants = self.new / 'ops/selfhosted'
        grants.mkdir(parents=True)
        (grants / '03-runtime-function-grants.sql').write_text('-- functions')
        with patch.object(d, 'run', side_effect=['', 'SUMMARY|12/12 checks OK (10 tables)']) as run:
            d.reconcile_runtime_grants(self.new)
        self.assertEqual(run.call_args_list[0].args[0], [
            'runuser', '-u', 'postgres', '--', 'psql', '--single-transaction',
            '-d', 'ship11_staging', '-v', 'ON_ERROR_STOP=1',
            '-f', self.new / 'ops/selfhosted/02-runtime-grants.sql',
            '-f', self.new / 'ops/selfhosted/03-runtime-function-grants.sql',
        ])
        self.assertEqual(run.call_args_list[1].args[0], [
            'runuser', '-u', 'postgres', '--', 'psql', '--quiet', '--tuples-only', '--no-align',
            '-d', 'ship11_staging', '-v', 'ON_ERROR_STOP=1',
            '-f', self.new / 'ops/selfhosted/04-check-runtime-grants.sql',
        ])

    def test_runtime_grants_check_failure_stops_before_switch(self):
        with patch.object(d, 'run', side_effect=['', 'SUMMARY|11/12 checks OK (10 tables)\napp.example:SELECT|MISSING_PRIVILEGE']):
            with self.assertRaisesRegex(RuntimeError, 'runtime grants verification failed'):
                d.reconcile_runtime_grants(self.new)

    def test_committed_reviewed_hashes_match_the_real_sql(self):
        repo = Path(__file__).resolve().parents[2]
        approvals = d.reviewed_migrations(repo)
        baseline = '1795651200000_password-client-sessions'
        new_sql = {p.stem for p in (repo / 'database/migrations').glob('*.sql') if p.stem > baseline}
        self.assertEqual(new_sql - approvals.keys(), set(), 'Add a compatibility review and exact hash for every new migration before deploy')

    def test_every_restart_clears_a_failed_start_limit_first(self):
        with patch.object(d, 'run') as run, patch.object(d, 'health', side_effect=[RuntimeError('503'), None]):
            with self.assertRaises(RuntimeError):
                d.switch(self.new, self.old)
        commands = [call.args[0] for call in run.call_args_list]
        self.assertEqual(commands, [['systemctl', 'reset-failed', d.SERVICE], ['systemctl', 'restart', d.SERVICE]] * 2)

    def test_failed_health_restores_previous_code_and_checks_it(self):
        with patch.object(d, 'run') as run, patch.object(d, 'health', side_effect=[RuntimeError('503'), None]) as health:
            with self.assertRaisesRegex(RuntimeError, 'previous code restored'):
                d.switch(self.new, self.old)
            self.assertEqual((self.root / 'current').resolve(), self.old)
            self.assertEqual(health.call_args_list[1].args, (self.old,))
            self.assertEqual(run.call_count, 4)

    def test_no_pending_keeps_config_keys_shared_files_reconciles_grants_and_never_migrates_or_seeds(self):
        shared = self.root / 'shared'
        shared.mkdir()
        for name in ['staging.env', 'keyring', 'image', 'revocation.json']:
            (shared / name).write_bytes(b'original bytes')
        with patch.object(d, 'verify_service'), patch.object(d, 'extract', return_value=self.new), \
             patch.object(d, 'probe', side_effect=['ready', 'ready', '[]']), patch.object(d, 'run'), \
             patch.object(d, 'backup') as backup, patch.object(d, 'migrate') as migrate, \
             patch.object(d, 'reconcile_runtime_grants') as grants, patch.object(d, 'switch'):
            d.update('archive', 'b' * 40)
            backup.assert_not_called()
            migrate.assert_not_called()
            grants.assert_called_once_with(self.new)
        self.assertTrue(all(p.read_bytes() == b'original bytes' for p in shared.iterdir()))

    def test_retry_after_committed_migration_reconciles_grants_with_zero_pending(self):
        calls = []

        def grants(_):
            calls.append('grants')
            if calls.count('grants') == 1:
                raise RuntimeError('runtime grants verification failed; release unchanged')

        with patch.object(d, 'verify_service'), patch.object(d, 'extract', return_value=self.new), \
             patch.object(d, 'probe', side_effect=['ready', 'ready', '["approved"]', 'ready', 'ready', '[]']), \
             patch.object(d, 'run'), patch.object(d, 'compatible'), \
             patch.object(d, 'backup', side_effect=lambda: calls.append('backup')), \
             patch.object(d, 'backup_offsite', side_effect=lambda: calls.append('offsite')), \
             patch.object(d, 'migrate', side_effect=lambda _: calls.append('migrate')), \
             patch.object(d, 'reconcile_runtime_grants', side_effect=grants), \
             patch.object(d, 'switch', side_effect=lambda *_: calls.append('switch')) as switch:
            with self.assertRaisesRegex(RuntimeError, 'runtime grants verification failed'):
                d.update('archive', 'b' * 40)
            switch.assert_not_called()
            self.assertEqual((self.root / 'current').resolve(), self.old)

            d.update('archive', 'b' * 40)

        self.assertEqual(calls, ['backup', 'offsite', 'migrate', 'grants', 'grants', 'switch'])

    def test_unapproved_migration_stops_before_backup_or_schema_change(self):
        with patch.object(d, 'verify_service'), patch.object(d, 'extract', return_value=self.new), \
             patch.object(d, 'probe', side_effect=['ready', 'ready', '["new-migration"]']), patch.object(d, 'run'), \
             patch.object(d, 'POLICY', self.root / 'missing'), patch.object(d, 'backup') as backup, patch.object(d, 'migrate') as migrate:
            with self.assertRaisesRegex(RuntimeError, 'reviewed backward-compatible hashes'):
                d.update('archive', 'b' * 40)
            backup.assert_not_called()
            migrate.assert_not_called()
        self.assertEqual((self.root / 'current').resolve(), self.old)

    def test_failed_backup_never_migrates(self):
        with patch.object(d, 'verify_service'), patch.object(d, 'extract', return_value=self.new), \
             patch.object(d, 'probe', side_effect=['ready', 'ready', '["approved"]']), patch.object(d, 'compatible'), patch.object(d, 'run'), \
             patch.object(d, 'backup', side_effect=RuntimeError('backup failed')), patch.object(d, 'migrate') as migrate:
            with self.assertRaisesRegex(RuntimeError, 'backup failed'):
                d.update('archive', 'b' * 40)
            migrate.assert_not_called()
        self.assertEqual((self.root / 'current').resolve(), self.old)

    def test_configured_offsite_backup_is_required_before_a_migration_and_a_failure_stops_it(self):
        env = self.root / 'backup.env'
        env.write_text('x')
        with patch.object(d, 'verify_service'), patch.object(d, 'extract', return_value=self.new), \
             patch.object(d, 'probe', side_effect=['ready', 'ready', '["approved"]']), patch.object(d, 'compatible'), patch.object(d, 'run'), \
             patch.object(d, 'backup'), patch.object(d, 'BACKUP_ENV', env), patch.object(d, 'migrate') as migrate, \
             patch.object(d.subprocess, 'run', side_effect=d.subprocess.CalledProcessError(1, 'systemctl')) as started:
            with self.assertRaisesRegex(RuntimeError, 'off-VPS backup before the migration failed; no migration applied'):
                d.update('archive', 'b' * 40)
            migrate.assert_not_called()
            self.assertEqual(started.call_args.args[0], ['systemctl', 'start', '--wait', '11ship-backup-predeploy.service'])
        self.assertEqual((self.root / 'current').resolve(), self.old)

    def test_configured_offsite_backup_success_lets_the_migration_run(self):
        env = self.root / 'backup.env'
        env.write_text('x')
        order = []
        with patch.object(d, 'verify_service'), patch.object(d, 'extract', return_value=self.new), \
             patch.object(d, 'probe', side_effect=['ready', 'ready', '["approved"]']), patch.object(d, 'compatible'), patch.object(d, 'run'), \
             patch.object(d, 'backup', side_effect=lambda: order.append('local')), patch.object(d, 'BACKUP_ENV', env), patch.object(d, 'switch'), \
             patch.object(d, 'migrate', side_effect=lambda release: order.append('migrate')), \
             patch.object(d, 'reconcile_runtime_grants', side_effect=lambda release: order.append('grants')), \
             patch.object(d.subprocess, 'run', side_effect=lambda *a, **k: order.append('offsite')):
            d.update('archive', 'b' * 40)
        self.assertEqual(order, ['local', 'offsite', 'migrate', 'grants'])

    def test_unconfigured_offsite_backup_is_said_out_loud_and_does_not_block(self):
        with patch.object(d, 'BACKUP_ENV', self.root / 'missing'), patch.object(d.subprocess, 'run') as started, patch('builtins.print') as printed:
            d.backup_offsite()
            started.assert_not_called()
        self.assertIn('WARNING: off-VPS backup is not configured', printed.call_args.args[0])

    def test_prune_only_old_code_preserves_shared_current_previous_and_links(self):
        obsolete = self.release('c')
        shared = self.root / 'shared'
        shared.mkdir()
        (shared / 'image').write_text('upload')
        (self.root / 'releases' / ('d' * 40)).symlink_to(shared)
        d.prune()
        self.assertFalse(obsolete.exists())
        self.assertTrue(self.old.exists() and self.new.exists())
        self.assertEqual((shared / 'image').read_text(), 'upload')

    def test_prune_refuses_release_containing_uploads(self):
        obsolete = self.release('c')
        (obsolete / 'image').write_text('do not delete')
        with self.assertRaisesRegex(RuntimeError, 'unlisted data'):
            d.prune()
        self.assertTrue((obsolete / 'image').exists())

    def test_archive_traversal_and_symlink_are_rejected(self):
        for kind in ['traversal', 'symlink']:
            archive = self.root / ('11ship-' + 'e' * 40 + '-ubuntu24-amd64.tar.gz')
            with tarfile.open(archive, 'w:gz') as tar:
                member = tarfile.TarInfo(('11ship-' + 'e' * 40 + '-ubuntu24-amd64/') + ('../../escaped' if kind == 'traversal' else 'link'))
                if kind == 'symlink':
                    member.type = tarfile.SYMTYPE
                    member.linkname = '/etc/11ship'
                tar.addfile(member, io.BytesIO())
            archive.with_name(archive.name + '.sha256').write_text(d.digest(archive) + '  ' + archive.name)
            with self.assertRaisesRegex(RuntimeError, 'unsafe artifact'):
                d.extract(archive, 'e' * 40)

    def test_rollback_requires_compatible_deploy_record(self):
        with patch.object(d, 'verify_service'), patch.object(d, 'switch') as switch:
            with self.assertRaises(FileNotFoundError):
                d.rollback()
            switch.assert_not_called()

    def test_operator_env_cannot_override_runtime_file(self):
        with patch.object(d, 'run', return_value='[]') as run:
            d.probe(self.new, 'plan', operator=True)
            args = run.call_args.args[0]
            self.assertLess(args.index('EnvironmentFile=' + d.OPERATOR), args.index('EnvironmentFile=' + d.ENV))

    def test_healthy_https_still_rejects_unavailable_android(self):
        responses = ['active', '{"data":{"status":"ready"}}\n200',
                     '{"data":{"registration_verification":"REQUIRED"}}\n200', '<script src="/js/dom/main.js"></script>\n200']
        with patch.object(d, 'run', side_effect=responses * 12), patch.object(d, 'time') as clock, \
             patch.object(d, 'probe', side_effect=RuntimeError('snapshot stale')) as probe:
            with self.assertRaisesRegex(RuntimeError, 'snapshot stale'):
                d.health(self.new)
            self.assertEqual(probe.call_count, 12)

    def test_rollback_can_recover_a_stopped_application(self):
        properties = {'User': 'ship11', 'Group': 'ship11', 'WorkingDirectory': str(self.root / 'current'),
                      'EnvironmentFiles': d.ENV + ' (ignore_errors=no)', 'ExecStart': 'node apps/backend/dist/main.js',
                      'Environment': '', 'RootDirectory': '', 'RootImage': ''}
        with patch.object(d, 'prop', side_effect=properties.get), patch.object(d, 'run', return_value='/opt/11ship/current/scripts/android-attestation-refresh.mjs /etc/11ship/trust/android-attestation-revocation.json') as run:
            d.verify_service()
            self.assertFalse(any('is-active' in call.args[0] for call in run.call_args_list))

    def test_only_exact_root_owned_non_writable_refresh_wrapper_is_accepted(self):
        from types import SimpleNamespace
        wrapper = self.root / 'refresh-android.sh'
        wrapper.write_text(d.REFRESH_WRAPPER_CONTENT)
        wrapper.chmod(0o755)
        properties = {'User': 'ship11', 'Group': 'ship11', 'WorkingDirectory': str(self.root / 'current'),
                      'EnvironmentFiles': d.ENV + ' (ignore_errors=no)', 'ExecStart': 'node apps/backend/dist/main.js',
                      'Environment': '', 'RootDirectory': '', 'RootImage': ''}
        start = '{ path=/opt/11ship/tools/refresh-android.sh ; argv[]=/opt/11ship/tools/refresh-android.sh ; }'
        with patch.object(d, 'prop', side_effect=properties.get), patch.object(d, 'run', return_value=start), \
             patch.object(d, 'REFRESH_WRAPPER', wrapper):
            with patch.object(Path, 'lstat', return_value=SimpleNamespace(st_uid=0, st_mode=0o100755)):
                d.verify_service()
                wrapper.write_text(d.REFRESH_WRAPPER_CONTENT + 'echo changed\n')
                with self.assertRaisesRegex(RuntimeError, 'wrapper content or permissions'):
                    d.verify_service()
            wrapper.write_text(d.REFRESH_WRAPPER_CONTENT)
            for owner, mode in [(1000, 0o100755), (0, 0o100775)]:
                with patch.object(Path, 'lstat', return_value=SimpleNamespace(st_uid=owner, st_mode=mode)):
                    with self.assertRaisesRegex(RuntimeError, 'wrapper content or permissions'):
                        d.verify_service()

    def test_verified_release_permissions_ignore_restrictive_umask(self):
        folder = self.new / 'apps/backend'
        folder.mkdir(parents=True)
        script = folder / 'main.js'
        script.write_text('code')
        executable = folder / 'tool'
        executable.write_text('tool')
        for path in (self.new, self.new / 'apps', folder):
            path.chmod(0o700)
        script.chmod(0o600)
        executable.chmod(0o700)
        d.make_release_readable(self.new)
        for path in (self.new, self.new / 'apps', folder):
            self.assertEqual(path.stat().st_mode & 0o777, 0o755)
        self.assertEqual(script.stat().st_mode & 0o777, 0o644)
        self.assertEqual(executable.stat().st_mode & 0o777, 0o755)
        self.assertEqual(script.read_text(), 'code')

    def test_existing_release_retry_checks_all_files_and_refuses_drift(self):
        import shutil
        verified = self.root / 'verified'
        shutil.copytree(self.new, verified)
        d.verify_existing_release(self.new, verified)
        (self.new / 'code').write_text('modified')
        with self.assertRaisesRegex(RuntimeError, 'never overwrite'):
            d.verify_existing_release(self.new, verified)
        self.assertEqual((self.new / 'code').read_text(), 'modified')

    def test_existing_release_retry_refuses_links_and_extra_files(self):
        import shutil
        verified = self.root / 'verified'
        shutil.copytree(self.new, verified)
        extra = self.new / 'extra'
        extra.write_text('user data')
        with self.assertRaisesRegex(RuntimeError, 'never overwrite'):
            d.verify_existing_release(self.new, verified)
        extra.unlink()
        extra.symlink_to(self.old / 'code')
        with self.assertRaisesRegex(RuntimeError, 'links or special'):
            d.verify_existing_release(self.new, verified)

    def test_same_release_retry_preserves_rollback_record(self):
        before = (self.root / 'previous').resolve()
        with patch.object(d, 'verify_service'), patch.object(d, 'extract', return_value=self.old), \
             patch.object(d, 'probe', side_effect=['ready', 'ready', '[]']), patch.object(d, 'run'), \
             patch.object(d, 'health') as health, patch.object(d, 'save_state') as save, \
             patch.object(d, 'reconcile_runtime_grants') as grants, patch.object(d, 'switch') as switch:
            d.update('archive', 'a' * 40)
            grants.assert_called_once_with(self.old)
            health.assert_called_once_with(self.old)
            switch.assert_not_called()
            save.assert_not_called()
        self.assertEqual((self.root / 'previous').resolve(), before)


    def routing_env(self, origin='http://127.0.0.1:18014'):
        (self.root / 'staging.env').write_text('APP_ENV=test\nM14_ROUTING_ORIGIN=' + origin + '\n')

    def gate_result(self, returncode=0, stderr=b''):
        return subprocess.CompletedProcess(args=[], returncode=returncode, stdout=b'== gateway check OK\n', stderr=stderr)

    def test_m14_gate_is_skipped_when_routing_is_not_configured(self):
        with patch.object(d.subprocess, 'run') as run_gate:
            d.m14_gate(self.new, 'update')
        run_gate.assert_not_called()

    def test_m14_gate_green_lets_the_deploy_continue(self):
        self.routing_env()
        (self.new / d.M14_GATE).parent.mkdir(parents=True)
        (self.new / d.M14_GATE).write_text('#!/bin/bash\n')
        with patch.object(d.subprocess, 'run', return_value=self.gate_result()) as run_gate:
            d.m14_gate(self.new, 'update')
        self.assertEqual(run_gate.call_args[0][0][:2], ['bash', str(self.new / d.M14_GATE)])

    def test_m14_gate_red_stops_the_update_before_any_change(self):
        self.routing_env()
        (self.new / d.M14_GATE).parent.mkdir(parents=True)
        (self.new / d.M14_GATE).write_text('#!/bin/bash\n')
        with patch.object(d, 'verify_service'), patch.object(d, 'extract', return_value=self.new),              patch.object(d.subprocess, 'run', return_value=self.gate_result(1, b'ERROR: gateway is not ready')),              patch.object(d, 'run') as run, patch.object(d, 'probe') as probe, patch.object(d, 'backup') as backup,              patch.object(d, 'migrate') as migrate, patch.object(d, 'switch') as switch:
            with self.assertRaisesRegex(RuntimeError, 'not ready for this backend; deploy stopped, nothing changed'):
                d.update('archive', 'b' * 40)
            run.assert_not_called()
            probe.assert_not_called()
            backup.assert_not_called()
            migrate.assert_not_called()
            switch.assert_not_called()
        self.assertEqual((self.root / 'current').resolve(), self.old)

    def test_m14_gate_missing_script_in_the_release_stops_the_deploy(self):
        self.routing_env()
        with self.assertRaisesRegex(RuntimeError, 'gate script is missing'):
            d.m14_gate(self.new, 'update')

    def test_rollback_is_paired_with_the_gateway_gate_before_the_switch(self):
        self.routing_env()
        (self.old / d.M14_GATE).parent.mkdir(parents=True)
        (self.old / d.M14_GATE).write_text('#!/bin/bash\n')
        state = {'previous': str(self.new), 'current': str(self.old), 'backward_compatible': True}
        (self.root / 'deploy-state.json').write_text(json.dumps(state))
        with patch.object(d, 'verify_service'), patch.object(d, 'probe', return_value='[]'),              patch.object(d.subprocess, 'run', return_value=self.gate_result(1, b'ERROR: gateway routeVersion is missing')),              patch.object(d, 'switch') as switch:
            with self.assertRaisesRegex(RuntimeError, 'rollback: routing gateway is not ready'):
                d.rollback()
            switch.assert_not_called()


class BackupRetentionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        backups = patch.object(d, 'BACKUPS', self.root)
        backups.start()
        self.addCleanup(backups.stop)
        for day in range(1, 13):
            (self.root / f'ship11_staging-202601{day:02d}T000000Z.dump').write_text('old')
        (self.root / 'manual-before-change.dump').write_text('keep')
        (self.root / 'spool').mkdir()

    def dumps(self):
        return sorted(path.name for path in self.root.glob('ship11_staging-*.dump'))

    def test_verified_backup_keeps_only_the_newest_ten_predeploy_dumps(self):
        def dump(*args, **kwargs):
            kwargs['stdout'].write(b'archive')
        with patch.object(d.subprocess, 'run', side_effect=dump), patch.object(d, 'run'):
            d.backup()
        names = self.dumps()
        self.assertEqual(len(names), 10)
        self.assertEqual(names[0], 'ship11_staging-20260104T000000Z.dump')
        self.assertTrue((self.root / 'manual-before-change.dump').exists())

    def test_the_dump_just_verified_survives_even_when_the_clock_went_backwards(self):
        for day in range(1, 13):
            (self.root / f'ship11_staging-209901{day:02d}T000000Z.dump').write_text('future')
        def dump(*args, **kwargs):
            kwargs['stdout'].write(b'archive')
        with patch.object(d.subprocess, 'run', side_effect=dump), patch.object(d, 'run'), \
             patch.object(d.time, 'strftime', return_value='20260201T000000Z'):
            d.backup()
        self.assertIn('ship11_staging-20260201T000000Z.dump', self.dumps())

    def test_failed_backup_removes_no_older_dump_and_leaves_no_partial_file(self):
        with patch.object(d.subprocess, 'run', side_effect=subprocess.CalledProcessError(1, 'pg_dump')):
            with self.assertRaises(RuntimeError):
                d.backup()
        self.assertEqual(len(self.dumps()), 12)


if __name__ == '__main__':
    unittest.main()
