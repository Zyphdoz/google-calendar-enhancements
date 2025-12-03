(() => {
    /**
     * Hides the calendars below from the My Calendars section on the left.
     * Note that this only removes the entry from the left sidebar, 
     * it does not toggle the actual calendar itself so if you want to 
     * enable/disable showing the actual calendar in the calendar view,
     * you should disable the extension, click the checkbox and re enable the extension.
     */
    const calendarsToHide = [
        'Tasks',
        'Birthdays'
    ];
    /**
     * The calendars in the list are positioned with translateY
     * so when we hide an element, it leaves an empty spot.
     * CALENDAR_HEIGHT represents the height of each element in
     * the calendar, and we use that to recalculate the translations.
     */
    const CALENDAR_HEIGHT = 32;

    const hideCalendars = () => {
        const CLASS_FOR_CALENDARS_IN_THE_LEFT_SIDEBAR = '.XXcuqd';
        const calendars = document.querySelectorAll(CLASS_FOR_CALENDARS_IN_THE_LEFT_SIDEBAR);

        let visibleIndex = 0;

        calendars.forEach((calendar) => {
            // stop if we reach "Other calendars"
            const parentIsOtherCalendars = calendar.closest('[aria-label="Other calendars"]');
            if (parentIsOtherCalendars) return;

            const CLASS_FOR_CALENDAR_NAME = '.toUqff';
            const calendarTitle = calendar.querySelector(CLASS_FOR_CALENDAR_NAME);
            const title = calendarTitle ? calendarTitle.textContent : "";
            const shouldHide = calendarsToHide.some(name => title.includes(name));
            if (shouldHide) {
                calendar.style.display = 'none';
            } else {
                calendar.style.transform = `translateY(${visibleIndex * CALENDAR_HEIGHT}px)`;
                visibleIndex++;
            }
        });

        /**
         * The container for the list of calendar names has a hardcoded height value
         * which is equal to number of calendars times 32px.
         * This line gets the container by id, and sets its height to the new appropriate height.
         */
        document.getElementById('dws12b').style.height = `${CALENDAR_HEIGHT * (visibleIndex)}px`; 
    };

    // run on an interval because if we run too early, the site may not have created the elements we are looking for yet.
    setInterval(()=>{
        hideCalendars();
    }, 5000);

})();