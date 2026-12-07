document.addEventListener("DOMContentLoaded", () => {
    // Анимация увеличения при наведении для всех карточек
    const interactiveCards = document.querySelectorAll(
        '.StudyMaterial, .transition, .capabilities, .action-btn, .feature-card'
    );

    interactiveCards.forEach(card => {
        card.addEventListener('mouseenter', () => {
            card.style.transform = 'scale(1.03)';
        });

        card.addEventListener('mouseleave', () => {
            card.style.transform = 'scale(1)';
        });
    });

    // Плавный переход к нужной секции по data-target
    const navCards = document.querySelectorAll('[data-target]');
    navCards.forEach(card => {
        card.addEventListener('click', () => {
            const targetSection = document.querySelector(card.getAttribute('data-target'));
            if (targetSection) {
                targetSection.scrollIntoView({ behavior: 'smooth' });
            }
        });
    });
});