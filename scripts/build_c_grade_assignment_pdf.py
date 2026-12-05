"""使用 ReportLab 生成 C 语言成绩统计器的作业要求 PDF。

讲义内容和页面布局定义在脚本中，无需命令行参数。直接运行时，将一页
A4 讲义写入仓库下的 output/pdf/c-grade-statistics-requirements.pdf。
"""
from pathlib import Path

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen.canvas import Canvas

OUTPUT = Path(__file__).resolve().parents[1] / 'output/pdf/c-grade-statistics-requirements.pdf'
FONT = 'STSong-Light'


def main():
    """绘制并保存一页作业要求讲义。

    使用模块内定义的文案与输出路径，创建缺失的输出目录，向 ReportLab
    注册中文字体，并写入或覆盖目标 PDF。

    Returns:
        None。
    """
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    pdfmetrics.registerFont(UnicodeCIDFont(FONT))
    page = Canvas(str(OUTPUT), pagesize=A4, invariant=True)
    page.setTitle('C 语言大作业 | 命令行成绩统计器')
    page.setAuthor('卓工协会')
    width, height = A4

    def label(x, y, content, size=12, color='#213047', font=FONT):
        """按距页面顶端的坐标在当前画布上绘制一行文字。

        Args:
            x: 距页面左边缘的水平坐标，单位为点。
            y: 距页面上边缘的文字基线位置，单位为点。
            content: 要绘制的文本。
            size: 字号，单位为点，默认为 12。
            color: 十六进制文字颜色。
            font: ReportLab 字体名称，默认为模块的中文字体。

        Returns:
            None。更新画布的填充色与字体，并将文字绘制到当前页面。
        """
        page.setFillColor(HexColor(color))
        page.setFont(font, size)
        page.drawString(x, height - y, content)

    def section(y, title, lines):
        """在当前页面绘制段落标题和正文。

        Args:
            y: 标题基线距页面顶端的距离，单位为点。
            title: 段落标题。
            lines: 按显示顺序排列的正文行，每行间距为 23 点。

        Returns:
            None。通过 label 将标题和正文写入画布。
        """
        label(48, y, title, 17, '#126A68')
        for index, line in enumerate(lines, 1):
            label(48, y + index * 23, line)

    page.setFillColor(HexColor('#17334F'))
    page.rect(0, height - 162, width, 162, fill=1, stroke=0)
    label(48, 51, '卓工协会 · C 语言大作业', 13, '#ACDDD8')
    label(48, 98, '命令行成绩统计器', 31, '#FFFFFF')
    label(48, 131, '使用 C 语言编写从标准输入读取成绩的命令行程序。', 13, '#DCEAF3')

    section(204, '输入与校验', [
        '先输入学生人数 N（1 至 100 的整数），再输入 N 个整数成绩。',
        '每个成绩应在 0 至 100 之间，输入值用空格或换行分隔。',
        '遇到非整数、数值越界或成绩数量不符时，给出错误提示并退出。',
    ])
    section(316, '统计与输出', [
        '输出平均分、最低分、最高分和及格率。60 分及以上计为及格。',
        '平均分为总分除以人数，及格率为及格人数除以总人数后转为百分数。',
        '平均分和及格率保留两位小数，及格率带百分号。',
    ])

    label(48, 428, '验收示例', 17, '#126A68')
    page.setFillColor(HexColor('#EDF5F6'))
    page.roundRect(48, height - 557, width - 96, 112, 8, fill=1, stroke=0)
    label(65, 470, '输入', 12, '#126A68')
    label(65, 494, '4', 12, font='Courier')
    label(65, 517, '59 60 100 0', 12, font='Courier')
    label(260, 470, '输出', 12, '#126A68')
    label(260, 494, '平均分 54.75     最低分 0', 12)
    label(260, 517, '最高分 100      及格率 50.00%', 12)
    label(48, 584, '补测单人成绩、全员及格、全员不及格及非法输入。')

    section(634, '提交材料', [
        '提交 C 源文件和 README，写明编译命令、运行方式和输入格式。',
        '在 README 中列出本页示例与补测的输入、预期结果和实际结果。',
    ])
    page.setStrokeColor(HexColor('#CBD8E3'))
    page.line(48, 60, width - 48, 60)
    label(48, height - 36, '卓工协会 · 作业要求', 10, '#58697A')
    label(width - 75, height - 36, '1 / 1', 10, '#58697A')
    page.showPage()
    page.save()


if __name__ == '__main__':
    main()
