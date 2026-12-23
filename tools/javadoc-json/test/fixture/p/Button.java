package p;

/** A subclass, like BBjButton. */
public class Button extends Base {
    /**
     * Creates a button.
     *
     * @param title
     */
    public Button(String title) {}

    /**
     * Clicks the button.
     *
     * @param times how often
     * @return true if it was clicked
     * @throws IllegalStateException if it is destroyed
     */
    public boolean click(int times) { return true; }

    public void run() {}
}
