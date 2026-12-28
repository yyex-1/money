from pathlib import Path
from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.shared import Inches,Pt,RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT,WD_CELL_VERTICAL_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from html import escape
import re,json,sys
sys.stdout.reconfigure(encoding='utf-8')
root=Path(__file__).resolve().parents[1]
source=root/'作业材料/作品说明.md'
lines=source.read_text(encoding='utf-8').splitlines()
out=root/'交付/第三轮';out.mkdir(parents=True,exist_ok=True)
template=root/'交付/第三轮/课程指定封面模板.docx'
cover_fields=['简记：离线记账 Android 应用','闫雅欣','数字经济2501','1025007563']
def fill_cover(doc):
 tb=doc.tables[0]
 for row,value in zip(tb.rows,cover_fields):
  row.cells[1].text=value
  for p in row.cells[1].paragraphs:
   p.paragraph_format.space_after=Pt(0)
   for run in p.runs:
    run.font.name='Microsoft YaHei';run._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'),'Microsoft YaHei');run.font.size=Pt(12)
 date=doc.paragraphs[10]
 date.clear();date.alignment=WD_ALIGN_PARAGRAPH.CENTER
 run=date.add_run('2026年 12月 28日');run.font.name='Microsoft YaHei';run.font.size=Pt(14)
 fill_cover_font=doc.core_properties
 fill_cover_font.title='《数智编程技术基础及应用》个人标志性成果作品说明文档'
 fill_cover_font.author='闫雅欣（数字经济2501，1025007563）'
cover_doc=Document(template);fill_cover(cover_doc)
cover_doc.save(out/'报告封面-已填写.docx')
doc=Document(template);fill_cover(doc)
cover_sec=doc.sections[0];cover_sec.different_first_page_header_footer=True
cover_sec.first_page_header.paragraphs[0].clear();cover_sec.first_page_footer.paragraphs[0].clear()
sec=doc.add_section(WD_SECTION.NEW_PAGE);sec.top_margin=Inches(.62);sec.bottom_margin=Inches(.62);sec.left_margin=Inches(.7);sec.right_margin=Inches(.7)
sec.header.paragraphs[0].text='简记 · 离线记账 Android 应用';sec.header.paragraphs[0].alignment=WD_ALIGN_PARAGRAPH.RIGHT
for r in sec.header.paragraphs[0].runs:r.font.name='Microsoft YaHei';r.font.size=Pt(8);r.font.color.rgb=RGBColor(120,120,120)
footer=sec.footer.paragraphs[0];footer.alignment=WD_ALIGN_PARAGRAPH.CENTER
footer.add_run('个人标志性作品说明  ·  2026-12-28     第 ')
field=OxmlElement('w:fldSimple');field.set(qn('w:instr'),'PAGE');footer._p.append(field);footer.add_run(' 页')
styles=doc.styles
for key,size,color in [('Normal',10,'343434'),('Title',26,'242424'),('Heading 1',17,'B9362D'),('Heading 2',13,'333333'),('Heading 3',11,'424242')]:
 if key not in [x.name for x in styles]:styles.add_style(key,WD_STYLE_TYPE.PARAGRAPH)
 s=styles[key];s.font.name='Microsoft YaHei';s._element.rPr.rFonts.set(qn('w:eastAsia'),'Microsoft YaHei');s.font.size=Pt(size);s.font.color.rgb=RGBColor.from_string(color)
 s.paragraph_format.space_before=Pt(7);s.paragraph_format.space_after=Pt(4)
def shade(cell,fill):
 pr=cell._tc.get_or_add_tcPr();shd=OxmlElement('w:shd');shd.set(qn('w:fill'),fill);pr.append(shd)
def add_table(rows):
 if not rows:return
 matrix=[]
 for line in rows:
  vals=[x.strip() for x in line.strip().strip('|').split('|')]
  if all(re.fullmatch(r':?-{3,}:?',x or '-')for x in vals):continue
  matrix.append(vals)
 if not matrix:return
 cols=max(map(len,matrix));tb=doc.add_table(rows=0,cols=cols);tb.alignment=WD_TABLE_ALIGNMENT.CENTER
 borders=OxmlElement('w:tblBorders')
 for edge in ('top','left','bottom','right','insideH','insideV'):
  item=OxmlElement('w:'+edge);item.set(qn('w:val'),'single');item.set(qn('w:sz'),'4');item.set(qn('w:color'),'AAAAAA');borders.append(item)
 tb._tbl.tblPr.append(borders)
 for ri,row in enumerate(matrix):
  cells=tb.add_row().cells
  for ci,cell in enumerate(cells):
   cell.vertical_alignment=WD_CELL_VERTICAL_ALIGNMENT.CENTER;cell.text=row[ci]if ci<len(row)else''
   if ri==0:shade(cell,'EDEFF2')
   for p in cell.paragraphs:
    p.paragraph_format.space_after=Pt(2);p.paragraph_format.space_before=Pt(2)
    for run in p.runs:run.font.name='Microsoft YaHei';run._element.rPr.rFonts.set(qn('w:eastAsia'),'Microsoft YaHei');run.font.size=Pt(8);run.bold=ri==0

def chunks(src):
 arr=src.splitlines();i=0
 while i<len(arr):
  s=arr[i].strip()
  if not s:i+=1;continue
  if s.startswith('|'):
   t=[]
   while i<len(arr)and arr[i].strip().startswith('|'):t.append(arr[i].strip());i+=1
   yield 'table',t;continue
  if s.startswith('!['):
   m=re.search(r'!\[([^]]*)\]\(([^)]+)\)',s);yield 'image',m.groups()if m else('', '');i+=1;continue
  if re.match(r'^#{1,3} ',s):yield 'heading',(len(s)-len(s.lstrip('#')),s.lstrip('#').strip());i+=1;continue
  if s.startswith('>'):yield 'quote',s[1:].strip();i+=1;continue
  if re.match(r'^[-*] ',s):yield 'bullet',s[2:];i+=1;continue
  if re.match(r'^\d+[.] ',s):yield 'bullet',re.sub(r'^\d+[.] ','',s);i+=1;continue
  buf=[s];i+=1
  while i<len(arr)and arr[i].strip()and not arr[i].lstrip().startswith(('#','|','- ','* ','>'))and not re.match(r'^\d+[.] ',arr[i].strip()):buf.append(arr[i].strip());i+=1
  yield 'paragraph',' '.join(buf)

first=True
first_body_heading=True
for kind,data in chunks(source.read_text(encoding='utf-8')):
 if first and kind=='heading' and data[0]==1:
  p=doc.add_paragraph(style='Title');p.alignment=WD_ALIGN_PARAGRAPH.CENTER;p.add_run(data[1]);first=False;continue
 first=False
 if kind=='heading':
  level,title=data
  if title.startswith('一、') and not first_body_heading:doc.add_page_break()
  if title.startswith('一、'):first_body_heading=False
  doc.add_heading(title,level=min(level,3))
 elif kind=='table':add_table(data)
 elif kind=='bullet':
  p=doc.add_paragraph();p.paragraph_format.left_indent=Inches(.22);p.add_run('• '+data)
 elif kind=='quote':
  p=doc.add_paragraph();p.paragraph_format.left_indent=Inches(.22);p.add_run(data).italic=True
 elif kind=='image':
  label,path=data
  candidates=[source.parent/path,root/path]
  img=next((x for x in candidates if x.exists()),None)
  if img:
   p=doc.add_paragraph();p.alignment=WD_ALIGN_PARAGRAPH.CENTER;p.add_run().add_picture(str(img),width=Inches(4.6))
   cap=doc.add_paragraph(label);cap.alignment=WD_ALIGN_PARAGRAPH.CENTER
 elif kind=='paragraph':
  p=doc.add_paragraph()
  for token in re.split(r'(`[^`]*`|\*\*[^*]+\*\*|\[[^]]+\]\([^)]+\))',data):
   if not token:continue
   if token.startswith('`'):r=p.add_run(token[1:-1]);r.font.name='Consolas';r.font.size=Pt(9)
   elif token.startswith('**'):p.add_run(token[2:-2]).bold=True
   elif token.startswith('['):p.add_run(re.match(r'\[([^]]+)',token).group(1))
   else:p.add_run(token)
doc.core_properties.title='简记：离线记账 Android 应用——个人标志性作品说明'
doc.core_properties.subject='课程三轮开发与最终成果说明'
doc.core_properties.author='闫雅欣（学号1025007563）'
doc.save(out/'简记作品说明.docx')
html=['<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>简记：离线记账 Android 应用——个人标志性作品说明</title><style>@page{size:A4;margin:18mm 17mm 19mm;@bottom-center{content:"简记 · 个人标志性作品说明  |  " counter(page);font:9pt "Microsoft YaHei","DengXian",sans-serif;color:#777}}@page:first{size:A4;margin:18mm 17mm 19mm;@bottom-center{content:""}}body{font:10.5pt/1.75 "Microsoft YaHei","DengXian",sans-serif;color:#303030}.cover{break-after:page;text-align:center;height:245mm;position:relative}.cover .university{font:26pt "华文中宋","SimSun",serif;font-weight:bold;margin:12mm 0 0}.cover .school{font-size:14pt;margin:0}.cover .course{font-size:16pt;margin:38mm 0 0}.cover .project{font-size:36pt;font-weight:bold;margin:8mm 0 0}.cover .subtitle{font-size:20pt;margin:0}.cover table{width:112mm;margin:24mm auto 0;border-collapse:collapse;text-align:left;font-size:14pt}.cover td{padding:4mm 3mm;border:0}.cover td:first-child{width:33mm}.cover .teacher{position:absolute;bottom:25mm;left:0;right:0;font-size:14pt}.cover .date{position:absolute;bottom:12mm;left:0;right:0;font-size:14pt}h1{font-size:27pt;text-align:center;color:#222;margin:18mm 0 10mm}h2{font-size:17pt;color:#b9362d;margin:15pt 0 6pt;break-after:avoid}h3{font-size:12pt;break-after:avoid}p{margin:4pt 0;orphans:3;widows:3}li{margin:3pt 0}table{border-collapse:collapse;width:100%;font-size:9pt;margin:8pt 0;break-inside:avoid}th,td{border:1px solid #aaa;padding:5px 7px;vertical-align:top}th{background:#eceef1}img{display:block;max-width:148mm;max-height:200mm;margin:6pt auto}figure{break-inside:avoid}blockquote{margin-left:15pt;color:#555}code{font-size:9pt}a{color:#326eaa}</style></head><body><section class="cover"><p class="university">武汉理工大学</p><p class="school">经济学院</p><p class="course">《数智编程技术基础及应用》</p><p class="project">个人标志性成果</p><p class="subtitle">作品说明文档</p><table><tr><td>作品名称</td><td>简记：离线记账 Android 应用</td></tr><tr><td>姓名</td><td>闫雅欣</td></tr><tr><td>班级</td><td>数字经济2501</td></tr><tr><td>学号</td><td>1025007563</td></tr></table><p class="teacher">指导教师：曹洪江</p><p class="date">2026年 12月 28日</p></section><section class="report">']
for kind,data in chunks(source.read_text(encoding='utf-8')):
 if kind=='heading':
  level,title=data;html.append(f'<h{level}>{escape(title)}</h{level}>')
 elif kind=='paragraph':
  s=escape(data);s=re.sub(r'\*\*(.*?)\*\*',r'<b>\1</b>',s);s=re.sub(r'`([^`]+)`',r'<code>\1</code>',s);s=re.sub(r'\[([^]]+)\]\(([^)]+)\)',r'<a href="\2">\1</a>',s);html.append('<p>'+s+'</p>')
 elif kind=='bullet':html.append('<li>'+escape(data)+'</li>')
 elif kind=='quote':html.append('<blockquote>'+escape(data)+'</blockquote>')
 elif kind=='image':
  label,path=data;clean=path.removeprefix('../');html.append(f'<figure><img src="../../{escape(clean)}" alt="{escape(label)}"><figcaption align="center">{escape(label)}</figcaption></figure>')
 elif kind=='table':
  matrix=[[x.strip()for x in l.strip().strip('|').split('|')]for l in data if not all(re.fullmatch(r':?-{3,}:?',x.strip()or'-')for x in l.strip().strip('|').split('|'))]
  if matrix:html.append('<table><thead><tr>'+''.join('<th>'+escape(x)+'</th>'for x in matrix[0])+'</tr></thead><tbody>'+''.join('<tr>'+''.join('<td>'+escape(x)+'</td>'for x in row)+'</tr>'for row in matrix[1:])+'</tbody></table>')
dochtml=out/'作品说明排版源.html';dochtml.write_text(''.join(html)+'</section></body></html>',encoding='utf-8')
print(json.dumps({'docx':str(out/'简记作品说明.docx'),'html':str(dochtml)},ensure_ascii=False))
