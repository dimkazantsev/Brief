from browser_support import qa_browser, visit
from pathlib import Path

with qa_browser() as (browser, base):
    Path("test-results").mkdir(exist_ok=True)
    for width in [320,393,768,1440]:
        page=browser.new_page(viewport={'width':width,'height':852})
        errors=[]
        page.on('pageerror',lambda e: errors.append(str(e)))
        visit(page, base + "task-board.html")
        def role(name):
            page.locator('#open-settings').click()
            page.locator('#actor').select_option(name)
            page.locator('#close-settings').click()
        def button(name):
            return page.get_by_role('button',name=name,exact=True)
        assert page.locator('.final-brand').bounding_box()['height']==63
        assert page.locator('#board-tabs button').all_text_contents()==['Проекты','Задачи','Файлы']
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
        page.screenshot(path=f'test-results/final-tasks-{width}.png')
        button('Проекты').click()
        assert page.locator('.project-card').count()==2
        page.screenshot(path=f'test-results/final-projects-{width}.png')
        button('Задачи').click()
        for name in ['a','b']:
            role(name)
            button('Принять').click()
            button('На проверку').click()
        role('owner')
        button('Одобрить').click()
        assert page.locator('.task-state[data-state=done]').count()==1
        page.locator('.board-task').filter(has_text='Подготовить программу встречи').get_by_role('button',name='Подробнее').click()
        assert page.locator('.task-detail').is_visible()
        button('История').click()
        assert page.locator('.task-detail').get_by_text('Владелец одобрил результат').count()==1
        button('Комментарии').click()
        page.get_by_label('Тестовый комментарий').fill('Проверка QA')
        button('Отправить').click()
        assert page.locator('.task-detail').get_by_text('Проверка QA',exact=True).is_visible()
        page.screenshot(path=f'test-results/final-detail-{width}.png')
        button('Закрыть задачу').click()
        role('external')
        assert page.get_by_role('heading',name='Доступ ограничен').count()==1
        assert not errors,errors
        print(f'PASS Figma Final workspace HTTP {width}px')
        page.close()
