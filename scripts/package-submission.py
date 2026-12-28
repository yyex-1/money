"""Build the course submission from explicit deliverables and a committed source snapshot.

Run from the project root: python scripts/package-submission.py
The owner can add 本人演示.mp4 under the staged 03 directory, then rerun.
The script never removes or rewrites the owner's video files.
"""

from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import json
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
DELIVERY = ROOT / '交付/第三轮'
NAME = '闫雅欣（标志性成果）'
STAGE = ROOT / '交付/提交包' / NAME
OUTPUT = ROOT / '交付' / (NAME + '.zip')
EXPECTED_APK = '9c2eba34ed3313a50416c3b930c9a5f4bf95013fca98c15b2e6c95fc4cbcca1a'


def digest(path):
    with path.open('rb') as stream:
        h = sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
        return h.hexdigest()


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT)


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    apk = DELIVERY / '简记-第三轮.apk'
    if digest(apk) != EXPECTED_APK:
        raise RuntimeError('APK hash differs from the verified CI artifact')
    verification = json.loads((ROOT / '作业材料/测试记录/第三轮/apk-verification.json').read_text('utf-8'))
    source_commit = git('rev-parse', 'HEAD').decode().strip()
    for filename in ('简记作品说明.docx', '简记作品说明.pdf', '报告封面-已填写.docx'):
        if not (DELIVERY / filename).is_file():
            raise FileNotFoundError(filename)

    files = {}

    def include(source, relative):
        target = STAGE / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        if source.resolve() != target.resolve():
            shutil.copy2(source, target)
        files[target.relative_to(STAGE).as_posix()] = target

    for filename in ('简记-第三轮.apk', 'BUILD.txt', 'SIGNING.txt', 'SHA256SUMS.txt', '安装与验收说明.md'):
        include(DELIVERY / filename, Path('01-安装包') / filename)
    for filename in ('简记作品说明.docx', '简记作品说明.pdf', '报告封面-已填写.docx'):
        include(DELIVERY / filename, Path('02-作品说明与AI说明') / filename)
    for filename in ('作品说明.md', 'AI使用说明-提交版.md', '完成度对照表.md'):
        include(ROOT / '作业材料' / filename, Path('02-作品说明与AI说明') / filename)
    include(ROOT / '作业材料/三分钟本人演示提纲.md', Path('03-本人演示视频/三分钟本人演示提纲.md'))
    video_dir = STAGE / '03-本人演示视频'
    videos = sorted(p for p in video_dir.iterdir() if p.is_file() and p.suffix.lower() in ('.mp4', '.mov'))
    for video in videos:
        if video.stat().st_size == 0:
            raise ValueError('Video file is empty: ' + video.name)
        include(video, Path('03-本人演示视频') / video.name)
    video_notice = video_dir / '视频状态.txt'
    video_notice.write_text(
        ('已收录本人提供的演示视频，时长约2分49秒；可见安装、主线、未保存操作提醒和备份。请本人确认口播内容及音质符合老师要求。\n' if videos else
         '待本人录制：请将最终视频命名为 本人演示.mp4，放进本目录，再运行打包脚本。\n') +
        '第一轮18秒手机操作片段不能代替最终本人讲解视频。自动打包不代表通过本人验收。\n', encoding='utf-8')
    include(video_notice, Path('03-本人演示视频/视频状态.txt'))

    source_zip = STAGE / '04-源码/简记源码.zip'
    source_zip.parent.mkdir(parents=True, exist_ok=True)
    top_entries = git('ls-tree', '-z', '--name-only', source_commit).decode('utf-8').split('\0')
    source_entries = [p for p in top_entries if p and p not in ('交付', '作业材料')]
    git('archive', '--format=zip', '--output=' + str(source_zip), source_commit, '--', *source_entries)
    include(source_zip, Path('04-源码/简记源码.zip'))
    source_note = STAGE / '04-源码/源码版本.txt'
    source_note.write_text(
        '仓库：https://github.com/yyex-1/money\n'
        f'源码归档提交：{source_commit}\n'
        f'APK构建源码提交：{verification["source_commit"]}\n'
        f'成功构建编号：{verification["run_id"]}\n'
        'APK源码之后的提交用于保存作品说明、证据和打包脚本。\n'
        '三轮标签：round1-v0.1.0、round2-v0.2.0、round3-v0.3.0。\n'
        '源码ZIP不包含Git数据库，完整提交历史请访问仓库。\n', encoding='utf-8')
    include(source_note, Path('04-源码/源码版本.txt'))
    for evidence in sorted((ROOT / '作业材料').rglob('*')):
        if evidence.is_file():
            include(evidence, Path('05-迭代证据') / evidence.relative_to(ROOT / '作业材料'))
    include(DELIVERY / '提交前检查.txt', Path('00-提交前检查.txt'))
    index = STAGE / '00-先读我.txt'
    index.write_text(
        '闫雅欣｜1025007563｜简记 Android 0.3.0\n\n'
        '01：最终APK、安装与验收、构建与签名校验。\n'
        '02：带学校指定封面的作品说明Word/PDF、AI使用说明、完成度。\n'
        '03：本人演示视频及提纲；详见视频状态.txt。\n'
        '04：Git已提交源码快照和版本索引。\n'
        '05：三轮原始记录、截图、测试和失败修复证据。\n\n' +
        ('已含本人2分49秒演示视频；请本人检查画面与音轨后提交。\n' if videos else '待本人录制并补入演示视频。\n') +
        '视频加入展开目录后，在项目根目录执行 python scripts/package-submission.py 更新ZIP。\n'
        '提交包已整理不代表作业全部完成；两个指定渠道均需本人提交。\n', encoding='utf-8')
    include(index, Path('00-先读我.txt'))
    manifest = {
        'generated_utc': datetime.now(timezone.utc).isoformat(),
        'name': '闫雅欣', 'student_id': '1025007563', 'class': '数字经济2501',
        'version': '0.3.0', 'source_archive_commit': source_commit,
        'apk_source_commit': verification['source_commit'], 'ci_run_id': verification['run_id'],
        'apk_sha256': EXPECTED_APK,
        'video_status': 'included_owner_provided_169_seconds' if videos else 'missing_owner_recording_required',
        'physical_final_apk_tested': bool(videos),
        'submitted_video_duration_seconds': 169 if videos else None,
        'video_observation': 'User-provided 2:49 handset recording shows matching final APK installation, account calibration, expense, budget, unsaved-exit dialog, file picker and summary; force-stop/relaunch not shown.' if videos else None,
        'files': [{'path': name, 'size': p.stat().st_size, 'sha256': digest(p)} for name, p in sorted(files.items())],
    }
    manifest_path = STAGE / '提交清单.json'
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    include(manifest_path, Path('提交清单.json'))
    # Write to a temporary file so a failed run cannot corrupt the existing ZIP.
    with tempfile.TemporaryDirectory(dir=ROOT / '交付') as temporary:
        built = Path(temporary) / 'submission.zip'
        with ZipFile(built, 'w', ZIP_DEFLATED, compresslevel=6) as archive:
            for name, path in sorted(files.items()):
                archive.write(path, NAME + '/' + name)
        with ZipFile(built) as archive:
            if archive.testzip() is not None:
                raise RuntimeError('ZIP CRC verification failed')
            for entry in manifest['files']:
                if sha256(archive.read(NAME + '/' + entry['path'])).hexdigest() != entry['sha256']:
                    raise RuntimeError('ZIP content verification failed: ' + entry['path'])
        shutil.copy2(built, OUTPUT)
    receipt = {k: v for k, v in manifest.items() if k != 'files'}
    receipt.update({'zip_path': OUTPUT.relative_to(ROOT).as_posix(), 'zip_sha256': digest(OUTPUT),
                    'zip_size': OUTPUT.stat().st_size, 'file_count': len(files),
                    'crc_and_all_file_hashes_verified': True})
    (DELIVERY / '提交包校验.json').write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(receipt, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
