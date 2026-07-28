document.addEventListener('DOMContentLoaded', function () {
  var burger = document.querySelector('.burger');
  var panel = document.querySelector('.mobile-panel');
  if (burger && panel) {
    burger.addEventListener('click', function () {
      var isOpen = panel.classList.toggle('open');
      burger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
  }
});
